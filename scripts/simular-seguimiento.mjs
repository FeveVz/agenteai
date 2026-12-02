#!/usr/bin/env node
/**
 * Muestra qué seguimientos mandaría el agente, sin mandar ninguno.
 *
 * Existe porque un seguimiento automático le escribe a gente real sin que
 * nadie lo revise antes. Con esto se lee lo que saldría —y a quién, y por
 * qué a los demás no— antes de encender nada o después de tocar el texto de
 * las instrucciones.
 *
 * Uso:
 *   node scripts/simular-seguimiento.mjs              lo que saldría AHORA
 *   node scripts/simular-seguimiento.mjs --historia 8 lo que habría recibido cada una de
 *                                                     las últimas 8 conversaciones colgadas,
 *                                                     si se las hubiera retomado 5 horas después
 *
 * No envía nada y no escribe en la base. Sí gasta una llamada al modelo por
 * cada mensaje que redacta.
 */

import 'dotenv/config';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const seg = require('../server/services/seguimiento');
const { obtenerSupabase } = require('../server/db');

const supabase = obtenerSupabase();
const args = process.argv.slice(2);
const iHistoria = args.indexOf('--historia');

function mostrar(numero, d) {
  console.log('\n' + '─'.repeat(70));
  console.log(`···${String(numero).slice(-4)}  ${d.encabezado || ''}`);
  if (d.ultimos) d.ultimos.forEach(l => console.log('   ' + l));
  console.log(d.mensaje ? `\n   → SALDRÍA: ${d.mensaje}` : `\n   → NO se le escribe: ${d.motivo}`);
  if (d.mensaje && d.motivo) console.log(`     (por qué: ${d.motivo})`);
}

if (iHistoria < 0) {
  const r = await seg.correrSeguimiento({ simular: true, supabase });
  console.log(`Conversaciones revisadas: ${r.revisadas}`);
  console.log(`Saldrían ${r.enviados} mensaje(s) y ${r.plantillas} plantilla(s); el modelo descartó ${r.descartados}.`);
  for (const d of r.detalle) mostrar(d.numero, { ...d, encabezado: d.situacion || d.camino });
  if (r.detalle.length === 0) {
    console.log('\nAhora mismo no hay ninguna conversación a la que le toque: o ya tienen visita, o ya se les');
    console.log('escribió, o el cliente escribió hace más de 24 horas (y a esas solo se llega con plantilla).');
  }
} else {
  const cuantas = Number(args[iHistoria + 1]) || 6;

  const { data: config } = await supabase.from('configuracion_agencia').select('*').order('id').limit(1).single();
  const { data: proyectos } = await supabase.from('proyectos').select('*').eq('activo', true).order('orden');
  const nombres = (proyectos || []).map(p => p.nombre);

  let filas = [];
  for (let d = 0; ; d += 1000) {
    const { data } = await supabase.from('mensajes_whatsapp')
      .select('numero_telefono, remitente, contenido_mensaje, tipo_mensaje, recibido_en')
      .not('tipo_mensaje', 'in', '(aviso,duena)').order('recibido_en').range(d, d + 999);
    if (!data || !data.length) break;
    filas = filas.concat(data);
    if (data.length < 1000) break;
  }

  const { data: visitas } = await supabase.from('visitas').select('numero_telefono').neq('estado', 'cancelada');
  const conVisita = new Set((visitas || []).map(v => v.numero_telefono));

  const porNumero = new Map();
  for (const m of filas) {
    if (!porNumero.has(m.numero_telefono)) porNumero.set(m.numero_telefono, []);
    porNumero.get(m.numero_telefono).push(m);
  }

  // Las más recientes primero, y solo las que quedaron sin visita.
  const colgadas = [...porNumero.entries()]
    .filter(([n, l]) => !conVisita.has(n) && l.some(m => m.remitente === 'usuario'))
    .sort((a, b) => (a[1][a[1].length - 1].recibido_en < b[1][b[1].length - 1].recibido_en ? 1 : -1))
    .slice(0, cuantas);

  const horarios = await seg.proximosHorarios(supabase, config);

  for (const [numero, lista] of colgadas) {
    const ultimo = lista[lista.length - 1];
    // Como si la corrida hubiera pasado seis horas después del último mensaje.
    const ahora = new Date(ultimo.recibido_en).getTime() + 6 * 3600000;
    const veredicto = seg.evaluarConversacion(lista, { ahora });

    const ultimos = lista.slice(-4).map(m =>
      `${m.remitente === 'usuario' ? 'CLIENTE' : 'AGENTE '} | ${String(m.contenido_mensaje).replace(/\s+/g, ' ').slice(0, 110)}`);
    const encabezado = `${lista.length} mensajes, último el ${ultimo.recibido_en.slice(0, 10)}`;

    if (veredicto.camino !== 'mensaje') {
      mostrar(numero, { encabezado, ultimos, motivo: `regla del código: ${veredicto.motivo}` });
      continue;
    }

    const nombre = seg.proyectoReciente(lista, nombres);
    const proyecto = (proyectos || []).find(p => p.nombre === nombre) || null;
    const borrador = await seg.redactar(lista, { config, proyecto, horarios, situacion: veredicto.situacion, ahora });
    mostrar(numero, {
      encabezado: `${encabezado} · ${veredicto.situacion} · ${nombre || 'sin proyecto'}`,
      ultimos, mensaje: borrador.mensaje, motivo: borrador.motivo,
    });
  }
}
