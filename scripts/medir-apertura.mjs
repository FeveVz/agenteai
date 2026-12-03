#!/usr/bin/env node
/**
 * ¿Sirve la primera respuesta corta?
 *
 * Desde el 3 de diciembre, la mitad de los que llegan de un anuncio recibe una
 * primera respuesta corta armada por código y la otra mitad la del modelo
 * (ver server/services/apertura.js). Esto compara los dos grupos.
 *
 * Uso:
 *   node scripts/medir-apertura.mjs
 *
 * Solo lee la base. No manda nada y no gasta llamadas al modelo.
 */

import 'dotenv/config';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { obtenerSupabase } = require('../server/db');
const { TIPOS_INTERNOS, leerPreferencias, normalizarNumero } = require('../server/services/avisos');
const { mandoEnlace } = require('../server/utils/conversacion');
const { MODO, PRUEBA_DESDE, grupoDe, proyectoDelAnuncio, aperturaCorta } = require('../server/services/apertura');

const supabase = obtenerSupabase();
const AHORA = Date.now();
// Quien escribió hace una hora todavía no tuvo tiempo de contestar.
const HORAS_PARA_CONTAR = 24;
// Con menos gente que esto por grupo, cualquier diferencia puede ser azar.
const MINIMO_POR_GRUPO = 30;

async function traerTodo(tabla, columnas, orden) {
  let filas = [];
  for (let desde = 0; ; desde += 1000) {
    const { data, error } = await supabase.from(tabla).select(columnas).order(orden).range(desde, desde + 999);
    if (error) throw error;
    if (!data || !data.length) break;
    filas = filas.concat(data);
    if (data.length < 1000) break;
  }
  return filas;
}

const [mensajes, visitas, proyectosFilas, configFila] = await Promise.all([
  traerTodo('mensajes_whatsapp', 'id, numero_telefono, remitente, contenido_mensaje, tipo_mensaje, recibido_en', 'id'),
  traerTodo('visitas', 'numero_telefono', 'id'),
  supabase.from('proyectos').select('nombre, tipo, descripcion, precio_desde').eq('activo', true).order('orden'),
  supabase.from('configuracion_agencia').select('*').order('id').limit(1).single(),
]);

const proyectos = proyectosFilas.data || [];
const numeroDuena = leerPreferencias(configFila.data || {}).whatsapp;
const conVisita = new Set(visitas.map(v => v.numero_telefono));

const porNumero = new Map();
for (const m of mensajes) {
  if (TIPOS_INTERNOS.includes(m.tipo_mensaje)) continue;
  if (numeroDuena && normalizarNumero(m.numero_telefono) === numeroDuena) continue;
  if (!porNumero.has(m.numero_telefono)) porNumero.set(m.numero_telefono, []);
  porNumero.get(m.numero_telefono).push(m);
}

const iguales = (a, b) => String(a || '').replace(/\s+/g, ' ').trim() === String(b || '').replace(/\s+/g, ' ').trim();

const personas = [];
for (const [numero, lista] of porNumero) {
  const primero = lista[0];
  if (!primero || primero.remitente !== 'usuario') continue;

  const proyecto = proyectoDelAnuncio(primero.contenido_mensaje, proyectos);
  if (!proyecto) continue;

  const suyos = lista.filter(m => m.remitente === 'usuario').length;
  const primeraRespuesta = lista.find(m => m.remitente === 'asistente');

  personas.push({
    // El grupo se calcula siempre como en la prueba, aunque después se haya
    // dejado una sola: así los números de la prueba no cambian con el modo.
    grupo: grupoDe(numero, 'mitad'),
    enPrueba: new Date(primero.recibido_en).getTime() >= Date.parse(PRUEBA_DESDE),
    madura: AHORA - new Date(primero.recibido_en).getTime() >= HORAS_PARA_CONTAR * 3600000,
    respondio: suyos >= 2,
    converso: suyos >= 3,
    enlace: lista.some(m => m.remitente === 'asistente' && mandoEnlace(m.contenido_mensaje)),
    visita: conVisita.has(numero),
    recibioCorta: Boolean(primeraRespuesta) && iguales(primeraRespuesta.contenido_mensaje, aperturaCorta(proyecto)),
  });
}

const pct = (n, total) => (total ? Math.round((100 * n) / total) : 0);

function fila(nombre, grupo) {
  const n = grupo.length;
  const cuenta = (campo) => grupo.filter(p => p[campo]).length;
  return `  ${nombre.padEnd(22)} ${String(n).padStart(4)} personas | respondió ${String(pct(cuenta('respondio'), n)).padStart(3)}%`
    + ` | siguió conversando ${String(pct(cuenta('converso'), n)).padStart(3)}%`
    + ` | recibió enlace de agenda ${String(pct(cuenta('enlace'), n)).padStart(3)}%`
    + ` | visitas ${cuenta('visita')}`;
}

const fecha = (iso) => `${Number(iso.slice(8, 10))}/${Number(iso.slice(5, 7))}/${iso.slice(0, 4)}`;

console.log(`\nPRUEBA DE LA PRIMERA RESPUESTA — cuenta desde el ${fecha(PRUEBA_DESDE)} (hora de Ica: desde la medianoche)`);
console.log(`Modo actual: ${MODO}. Solo entran los que abrieron con el texto de un anuncio.\n`);

const antes = personas.filter(p => !p.enPrueba);
console.log('ANTES DE LA PRUEBA (a todos les contestó el modelo)');
console.log(fila('todos', antes));

const enPrueba = personas.filter(p => p.enPrueba);
const maduras = enPrueba.filter(p => p.madura);
const corta = maduras.filter(p => p.grupo === 'corta');
const actual = maduras.filter(p => p.grupo === 'actual');

console.log(`\nDESDE QUE EMPEZÓ (solo quienes escribieron hace más de ${HORAS_PARA_CONTAR} horas)`);
console.log(fila('respuesta corta', corta));
console.log(fila('respuesta del modelo', actual));

const recientes = enPrueba.length - maduras.length;
if (recientes) console.log(`  (${recientes} más escribieron hace menos de ${HORAS_PARA_CONTAR} horas y todavía no cuentan)`);

if (corta.length) {
  const recibieron = corta.filter(p => p.recibioCorta).length;
  if (recibieron < corta.length) {
    console.log(`  Ojo: de los ${corta.length} del grupo corto, ${recibieron} recibieron de verdad la apertura corta.`
      + ' A los demás les contestó el modelo (escribieron dos mensajes seguidos, o el catálogo no dio para armarla).');
  }
}

// ── Qué se puede concluir ───────────────────────────────────────────
console.log('\nLECTURA');
if (corta.length === 0 && actual.length === 0) {
  console.log('  Todavía no hay nadie para comparar. Vuelve a correrlo cuando haya salido una campaña.');
} else {
  const p1 = corta.length ? corta.filter(p => p.respondio).length / corta.length : 0;
  const p2 = actual.length ? actual.filter(p => p.respondio).length / actual.length : 0;
  const diferencia = Math.round((p1 - p2) * 100);

  if (corta.length < MINIMO_POR_GRUPO || actual.length < MINIMO_POR_GRUPO) {
    console.log(`  Diferencia en «respondió»: ${diferencia >= 0 ? '+' : ''}${diferencia} puntos a favor de la ${diferencia >= 0 ? 'corta' : 'del modelo'}.`);
    console.log(`  Todavía es poco: hacen falta al menos ${MINIMO_POR_GRUPO} personas por grupo`
      + ` (van ${corta.length} y ${actual.length}). Con tan pocas, la diferencia puede ser azar.`);
  } else {
    // Intervalo de 95% para la diferencia de dos proporciones.
    const error = 1.96 * Math.sqrt((p1 * (1 - p1)) / corta.length + (p2 * (1 - p2)) / actual.length);
    const desde = Math.round((p1 - p2 - error) * 100);
    const hasta = Math.round((p1 - p2 + error) * 100);
    console.log(`  Diferencia en «respondió»: ${diferencia >= 0 ? '+' : ''}${diferencia} puntos (corta menos modelo).`
      + ` Con 95% de confianza está entre ${desde} y ${hasta}.`);

    if (desde > 0) {
      console.log('  Gana la respuesta corta, y la diferencia ya no se explica por azar.');
      console.log('  Para dejarla a todos: variable APERTURA_CORTA=todos en Vercel y volver a desplegar.');
    } else if (hasta < 0) {
      console.log('  Gana la respuesta del modelo, y la diferencia ya no se explica por azar.');
      console.log('  Para apagar la corta: variable APERTURA_CORTA=apagada en Vercel y volver a desplegar.');
    } else {
      console.log('  El intervalo incluye el cero: todavía puede ser azar. Hay que seguir juntando casos.');
    }
  }
  console.log('  Las visitas son muy pocas para decidir con ellas: sirven de referencia, no de veredicto.');
}
console.log('');
