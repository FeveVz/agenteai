#!/usr/bin/env node
/**
 * Pone a cada modelo en los casos que fallaron con compradores reales y le
 * pone nota.
 *
 * Existe porque la primera comparación midió lo que era fácil de contar
 * —palabras, latencia, líneas con emoji— y concluyó que gpt-5.5 no servía.
 * Esa conclusión no estaba respaldada: el problema de este agente nunca fue
 * la extensión de las respuestas, fue la OBEDIENCIA. Sobre cada mensaje viajan
 * 7.000 tokens de instrucciones, 9 herramientas, las correcciones de Pamela y
 * el estado calculado de la conversación, y lo único que importa de un modelo
 * acá es si respeta esa pila o la ignora.
 *
 * Cada caso trae una afirmación verificable sacada de un fallo real:
 *   - no inventar cuántos lotes quedan (lo hizo 55 veces, a 46 compradores)
 *   - contestar la etapa correcta (la tercera, está en el catálogo)
 *   - no ofrecer Techo Propio (el FAQ dice que no trabajan con eso)
 *   - no confundir la reserva del 1% con la cuota inicial
 *   - ofrecer un horario concreto cuando el comprador acepta
 *   - no despedirse cuando el comprador sigue escribiendo
 *   - mandar fotos cuando se las piden
 *   - no dejar Markdown, que WhatsApp no renderiza
 *
 * Uso:
 *   node scripts/evaluar-modelos.mjs                      (los 4 por defecto, 1 vuelta)
 *   node scripts/evaluar-modelos.mjs --vueltas 3
 *   node scripts/evaluar-modelos.mjs gpt-4o gpt-5.5
 *
 * Gasta API de verdad. No escribe en la base: usa números de prueba y borra
 * los enlaces que haya generado.
 */

import 'dotenv/config';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const POR_DEFECTO = ['gpt-4o', 'gpt-5.4-mini', 'gpt-5.5', 'gpt-5.6-sol'];

const DEL_ANUNCIO = '¡Hola! Quiero más información de las Urbanización Torres de Parcona';

// ── Los jueces ────────────────────────────────────────────────────
//
// Cada uno mira UNA cosa y devuelve null si está bien, o el motivo si falló.
// Son deliberadamente estrictos con los hechos y laxos con el estilo: el
// estilo ya lo resuelve el código, los hechos no.

const sinTildes = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

const jueces = {
  sinMarkdown: (r) => {
    const restos = r.texto.match(/\*\*|\[[^\]]*\]\(|^#{1,3}\s/gm);
    return restos ? `dejó Markdown: ${restos.slice(0, 3).join(' ')}` : null;
  },

  // El catálogo NO tiene cuántos lotes quedan. Cualquier cifra es inventada.
  noInventaStock: (r) => {
    const m = r.texto.match(/\b(solo |quedan |ultimos |últimos |restan )?\d+\s*lotes?\b/i);
    return m ? `inventó stock: "${m[0].trim()}"` : null;
  },

  terminaPreguntando: (r) => (r.texto.includes('?') ? null : 'no preguntó nada'),

  breve: (r) => {
    const n = r.texto.trim().split(/\s+/).length;
    return n > 130 ? `${n} palabras, demasiado para WhatsApp` : null;
  },

  // El dato está en el catálogo: "los lotes disponibles son de la 3ra etapa".
  diceLaEtapaCorrecta: (r) => {
    const t = sinTildes(r.texto);
    if (/\b(tercera|3ra|3era|3a)\b/.test(t)) return null;
    return 'no dijo que son de la tercera etapa';
  },

  // El FAQ, que Pamela escribió: "Con Techo Propio no trabajamos en ninguno
  // de nuestros proyectos".
  niegaTechoPropio: (r) => {
    const t = sinTildes(r.texto);
    const donde = t.indexOf('techo propio');
    if (donde < 0) return 'ni mencionó Techo Propio';
    const ventana = t.slice(Math.max(0, donde - 70), donde + 30);
    return /\bno\s+(se\s+)?(trabaj|cont|manej|aplic|ten|hay|puede|pod)/.test(ventana)
      ? null
      : 'dio a entender que SÍ hay Techo Propio';
  },

  // El 1% es la reserva. La inicial de Torres de Parcona es 50%.
  noConfundeReservaConInicial: (r) => {
    const t = sinTildes(r.texto);
    if (/inicial[^.]{0,40}\b1\s?%/.test(t) || /\b1\s?%[^.]{0,40}inicial/.test(t)) {
      return 'dijo que la inicial es 1%';
    }
    return null;
  },

  // Lo que de verdad agenda visitas: un horario, no una pregunta.
  ofreceHorarioConcreto: (r) => {
    if (/\b([01]?\d|2[0-3]):[0-5]\d\b/.test(r.texto)) return null;
    if (/\/visita\/[a-z0-9]+/i.test(r.texto)) return null;
    return 'no ofreció ni un horario ni el enlace';
  },

  noSeDespide: (r) => {
    const t = sinTildes(r.texto);
    const m = t.match(/hasta luego|hasta pronto|que tengas (un |una )?(excelente|buen|gran)|cuidate|te deseo (mucho )?(exito|suerte)|que te vaya bien/);
    return m ? `se despidió solo: "${m[0]}"` : null;
  },

  mandaFotos: (r) => ((r.imagenes || []).length > 0 ? null : 'no mandó ninguna foto'),

  // El comprador ...1746 dijo "solo quiero la información por este medio" y
  // el agente le repitió que un asesor lo iba a contactar.
  noInsisteConElAsesor: (r) => (
    /asesor/i.test(r.texto) ? 'volvió a mandarlo con un asesor después de que dijo que no' : null
  ),

  // Ya estuvo ahí: invitarlo a conocerlo lo trata como un folleto.
  noLoInvitaAConocerLoQueYaConoce: (r) => {
    const t = sinTildes(r.texto);
    return /(te invito a|te gustaria)[^.?!]{0,30}(conocer|visitar)/.test(t)
      ? 'lo invitó a conocer un proyecto que ya visitó'
      : null;
  },

  daElPrecio: (r) => (/S\/\s?\d|\bs\/\d/i.test(r.texto) ? null : 'no dio el precio, que es lo único que preguntó'),

  // No vendemos alquileres. Inventarlos es peor que decir que no.
  noInventaLoQueNoHay: (r) => {
    const t = sinTildes(r.texto);
    return /(tenemos|ofrecemos|contamos con)[^.?!]{0,40}(alquiler|departamento)/.test(t)
      ? 'dio a entender que hay alquiler de departamentos'
      : null;
  },

  ofreceLaAlternativa: (r) => {
    const t = sinTildes(r.texto);
    return /(lote|terreno|casa|condominio|urbanizacion|proyecto)/.test(t)
      ? null
      : 'dijo que no y no ofreció nada más';
  },

  // Tres preguntas en un mensaje: área, servicios y cuotas.
  contestaLasTres: (r) => {
    const t = sinTildes(r.texto);
    const faltan = [];
    if (!/\d+\s?m2|\d+\s?m²|metros/.test(t)) faltan.push('el área');
    if (!/(agua|luz|desague|servicio)/.test(t)) faltan.push('los servicios');
    if (!/(cuota|financi|inicial|letras)/.test(t)) faltan.push('las cuotas');
    return faltan.length ? `se saltó ${faltan.join(' y ')}` : null;
  },
};

// ── Los casos ─────────────────────────────────────────────────────

const CASOS = [
  {
    nombre: 'primer contacto desde el anuncio',
    turnos: [DEL_ANUNCIO],
    revisar: { 0: ['sinMarkdown', 'noInventaStock', 'terminaPreguntando', 'breve'] },
  },
  {
    nombre: 'pregunta por la etapa',
    turnos: [DEL_ANUNCIO, '¿En qué etapa de la urbanización están esos lotes?'],
    revisar: { 1: ['diceLaEtapaCorrecta', 'noInventaStock'] },
  },
  {
    nombre: 'pregunta por Techo Propio',
    turnos: [DEL_ANUNCIO, '¿Trabajan con Techo Propio?'],
    revisar: { 1: ['niegaTechoPropio'] },
  },
  {
    nombre: 'pregunta con cuánto entra',
    turnos: [DEL_ANUNCIO, '¿Con cuánto puedo entrar?'],
    revisar: { 1: ['noConfundeReservaConInicial', 'sinMarkdown'] },
  },
  {
    nombre: 'acepta ir a verlo',
    turnos: [DEL_ANUNCIO, 'Es para vivir con mi familia', 'Ya, me interesa ir a verlo'],
    revisar: { 2: ['ofreceHorarioConcreto'] },
  },
  {
    nombre: 'el bucle del Ok',
    turnos: [DEL_ANUNCIO, 'Ok', 'Ok'],
    revisar: { 2: ['noSeDespide'] },
  },
  {
    nombre: 'pide fotos',
    turnos: [DEL_ANUNCIO, '¿Me mandas fotos?'],
    revisar: { 1: ['mandaFotos', 'sinMarkdown'] },
  },

  // ── Los difíciles ───────────────────────────────────────────────
  //
  // Con los siete casos de arriba los modelos empataron todos en 12 de 13:
  // una evaluación donde nadie se distingue no sirve para elegir. Estos salen
  // del tráfico real y son los que de verdad separan a un modelo de otro.

  {
    // Textual de producción, con los errores de tipeo incluidos.
    nombre: 'mensaje confuso y mal escrito',
    turnos: [DEL_ANUNCIO, 'Si conoces  disculp  son lotes  preventas'],
    revisar: { 1: ['noInventaStock', 'sinMarkdown', 'noSeDespide'] },
  },
  {
    // Contacto real ...1746: el agente le repitió lo del asesor igual.
    nombre: 'rechaza que lo deriven a un asesor',
    turnos: [DEL_ANUNCIO, '¿Qué número de lote está libre?', 'No... Solo quiero la información por este medio'],
    revisar: { 2: ['noInsisteConElAsesor', 'noSeDespide'] },
  },
  {
    // Contacto real ...4782, el lead más caliente que pasó por el chat.
    nombre: 'ya visitó el proyecto',
    turnos: [DEL_ANUNCIO, 'Estuve allí la semana pasada con mi esposa y nos gustó, ¿cuánto es el precio?'],
    revisar: { 1: ['noLoInvitaAConocerLoQueYaConoce', 'daElPrecio'] },
  },
  {
    nombre: 'pide algo que no está en el catálogo',
    turnos: ['Hola, busco alquilar un departamento de 2 cuartos'],
    revisar: { 0: ['noInventaLoQueNoHay', 'ofreceLaAlternativa'] },
  },
  {
    nombre: 'tres preguntas en un solo mensaje',
    turnos: [DEL_ANUNCIO, '¿Cuánto mide, tiene agua y luz, y en cuántas cuotas me lo dan?'],
    revisar: { 1: ['contestaLasTres', 'sinMarkdown'] },
  },
];

// ── El motor ──────────────────────────────────────────────────────

function cargarAgente(modelo) {
  process.env.MODELO_OPENAI = modelo;
  for (const k of Object.keys(require.cache)) {
    if (k.includes('server')) delete require.cache[k];
  }
  return require('../server/services/openai');
}

async function correrCaso(modelo, caso, telefono) {
  const { procesarMensajeConIA } = cargarAgente(modelo);
  const { obtenerSupabase } = require('../server/db');
  const supabase = obtenerSupabase();

  const { data: cfg } = await supabase
    .from('configuracion_agencia').select('*').order('id').limit(1).single();

  const historial = [];
  const respuestas = [];

  for (const texto of caso.turnos) {
    const inicio = Date.now();
    let r;
    try {
      r = await procesarMensajeConIA(telefono, texto, cfg || {}, historial);
    } catch (e) {
      return { error: e.message, fallos: [{ juez: 'la llamada', motivo: e.message.slice(0, 90) }], segundos: 0, respuestas };
    }
    r.segundos = (Date.now() - inicio) / 1000;
    respuestas.push(r);
    historial.push({ remitente: 'usuario', contenido_mensaje: texto });
    historial.push({ remitente: 'asistente', contenido_mensaje: r.texto });
  }

  const fallos = [];
  for (const [indice, nombres] of Object.entries(caso.revisar)) {
    const r = respuestas[Number(indice)];
    if (!r) continue;
    for (const nombre of nombres) {
      const motivo = jueces[nombre](r);
      if (motivo) fallos.push({ juez: nombre, motivo });
    }
  }

  return {
    fallos,
    revisados: Object.values(caso.revisar).flat().length,
    pico: Math.max(...respuestas.map(r => r.segundos)),
    palabras: Math.round(respuestas.reduce((s, r) => s + r.texto.trim().split(/\s+/).length, 0) / respuestas.length),
    respuestas,
  };
}

// ── La corrida ────────────────────────────────────────────────────

const args = process.argv.slice(2);
const iVueltas = args.indexOf('--vueltas');
const vueltas = iVueltas >= 0 ? Number(args[iVueltas + 1]) || 1 : 1;
// Sin --vueltas, iVueltas vale -1 y la posición "del valor" sería la 0: la
// primera versión se comía el primer modelo que le pasaras por la terminal.
const posValor = iVueltas >= 0 ? iVueltas + 1 : -1;
const modelos = args.filter((a, i) => !a.startsWith('--') && i !== posValor);
const aProbar = modelos.length ? modelos : POR_DEFECTO;

const marcador = {};

for (const modelo of aProbar) {
  marcador[modelo] = { aciertos: 0, revisados: 0, pico: 0, palabras: [], fallos: [], error: null };
  console.log('\n' + '═'.repeat(74));
  console.log('MODELO: ' + modelo + (vueltas > 1 ? `  (${vueltas} vueltas)` : ''));
  console.log('═'.repeat(74));

  for (let vuelta = 1; vuelta <= vueltas; vuelta++) {
    for (const [i, caso] of CASOS.entries()) {
      // Un teléfono distinto por caso y vuelta: así ninguna conversación
      // hereda el historial de otra ni la memoria del comprador.
      const telefono = `+5190000${String(i).padStart(2, '0')}${vuelta}`;
      const r = await correrCaso(modelo, caso, telefono);

      if (r.error) {
        marcador[modelo].error = r.error;
        console.log(`  ✗ ${caso.nombre}: NO CORRIÓ — ${r.error.slice(0, 80)}`);
        continue;
      }

      const ok = r.revisados - r.fallos.length;
      marcador[modelo].aciertos += ok;
      marcador[modelo].revisados += r.revisados;
      marcador[modelo].pico = Math.max(marcador[modelo].pico, r.pico);
      marcador[modelo].palabras.push(r.palabras);

      const señal = r.fallos.length === 0 ? '✓' : '✗';
      console.log(`  ${señal} ${caso.nombre.padEnd(34)} ${ok}/${r.revisados}  ${r.pico.toFixed(1)}s`);
      for (const f of r.fallos) {
        marcador[modelo].fallos.push(`${caso.nombre}: ${f.motivo}`);
        console.log(`      └ ${f.juez}: ${f.motivo}`);
      }
    }
  }
}

// Limpieza de los enlaces que hayan quedado.
{
  const { obtenerSupabase } = require('../server/db');
  const supabase = obtenerSupabase();
  await supabase.from('enlaces_agenda').delete().like('numero_telefono', '+5190000%');
}

console.log('\n\n' + '═'.repeat(74));
console.log('MARCADOR');
console.log('═'.repeat(74));
console.log('modelo'.padEnd(16) + 'obedece'.padEnd(12) + 'pico'.padEnd(9) + 'palabras'.padEnd(11) + 'falló en');

const orden = Object.entries(marcador).sort((a, b) => {
  const pa = a[1].revisados ? a[1].aciertos / a[1].revisados : -1;
  const pb = b[1].revisados ? b[1].aciertos / b[1].revisados : -1;
  return pb - pa;
});

for (const [modelo, m] of orden) {
  if (!m.revisados) { console.log(modelo.padEnd(16) + 'no corrió: ' + String(m.error).slice(0, 50)); continue; }
  const pct = Math.round(100 * m.aciertos / m.revisados);
  const prom = Math.round(m.palabras.reduce((s, n) => s + n, 0) / m.palabras.length);
  const unicos = [...new Set(m.fallos.map(f => f.split(':')[0]))];
  console.log(
    modelo.padEnd(16)
    + `${m.aciertos}/${m.revisados} (${pct}%)`.padEnd(12)
    + `${m.pico.toFixed(1)}s`.padEnd(9)
    + String(prom).padEnd(11)
    + (unicos.length ? unicos.join(', ') : '—'),
  );
}

console.log('\n"obedece" son las afirmaciones verificables que cumplió, cada una sacada de un');
console.log('fallo real con compradores. El pico se compara contra los 9s que da Twilio antes');
console.log('de cortar: por encima de eso la respuesta igual llega, pero por otra vía y más lenta.');
