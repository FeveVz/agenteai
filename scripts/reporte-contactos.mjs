#!/usr/bin/env node
/**
 * El reporte de a quién tiene que escribirle la dueña, en Excel.
 *
 * Reemplaza al seguimiento automático, que se apagó el 2 de diciembre: en vez
 * de que el agente le escriba solo a quien se quedó en silencio, la dueña
 * recibe la lista ordenada, con lo que dijo cada uno, un mensaje ya redactado
 * y un enlace que le abre el chat de WhatsApp desde la misma celda.
 *
 * Uso:
 *   node scripts/reporte-contactos.mjs
 *
 * Lee la base (solo lee), deja los datos en reportes/contactos.json y llama a
 * scripts/reporte_contactos.py, que arma el Excel en reportes/. Esa carpeta
 * no se sube al repositorio: tiene los teléfonos de los clientes.
 */

import 'dotenv/config';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { obtenerSupabase } = require('../server/db');
const { TIPOS_INTERNOS, leerPreferencias, normalizarNumero, enlaceWhatsApp } = require('../server/services/avisos');
const { evaluarConversacion, situacionDe, proyectoReciente } = require('../server/services/seguimiento');
const { esAlcanzable, dondeQuedo } = require('../server/routes/embudo');
const { aceptoVisita, proponeVisita, mandoEnlace, yaVisito } = require('../server/utils/conversacion');
const { resultadoDe } = require('../server/services/cierreDeVisitas');
const { limpiarNombreDePerfil } = require('../server/utils/perfil');

const raiz = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const supabase = obtenerSupabase();
const AHORA = Date.now();

// Pasado este tiempo ya no es "se quedó en silencio": es alguien que consultó
// hace mucho. Va al final, pero va, porque nunca nadie le volvió a escribir.
const DIAS_RECIENTE = 30;
const DIAS_MAXIMOS = 120;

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

/** La hora de Ica, como texto local "YYYY-MM-DDTHH:MM:SS" (Perú es UTC-5 todo el año). */
const enIca = (iso) => new Date(new Date(iso).getTime() - 5 * 3600000).toISOString().slice(0, 19);
const diasDesde = (iso) => Math.floor((AHORA - new Date(iso).getTime()) / 86400000);

function primerNombre(nombre) {
  const limpio = String(nombre || '').trim().split(/\s+/)[0] || '';
  return limpio ? limpio.charAt(0).toUpperCase() + limpio.slice(1).toLowerCase() : '';
}

function fechaCorta(iso) {
  const [, mes, dia] = String(iso).slice(0, 10).split('-');
  return `${Number(dia)}/${Number(mes)}`;
}

// ── El mensaje que la dueña puede mandar tal cual ───────────────────
//
// Están escritos como escribe ella (salió de sus mensajes reales en el
// panel: "Hola, te saluda Pamela asesora del proyecto…"). Sin precios ni
// horarios: eso lo pone ella al momento de mandar, que es quien sabe.

/** "Urbanización Torres de Parcona" → "Torres de Parcona", que es como lo dice la gente. */
function nombreCorto(proyecto) {
  return String(proyecto || '').replace(/^(urbanizaci[oó]n|condominio campestre|condominio)\s+/i, '').trim();
}

function mensajePara(caso, { nombre, proyecto, duena, fechaVisita }) {
  const hola = nombre ? `Hola ${nombre}` : 'Hola';
  // El proyecto se nombra una sola vez, en el saludo: repetirlo en cada frase
  // es lo que hace que un mensaje suene a máquina.
  const soy = proyecto
    ? `te saluda ${duena}, asesora del proyecto ${nombreCorto(proyecto)}`
    : `te saluda ${duena}, asesora inmobiliaria en Ica`;
  const elProyecto = proyecto ? 'el proyecto' : 'nuestros proyectos';

  switch (caso) {
    case 'pidio_hablar':
      return `${hola}, ${soy}. Me avisaron que querías conversar conmigo directamente, disculpa la demora. Cuéntame, ¿en qué te puedo ayudar?`;
    case 'sin_respuesta':
      return `${hola}, ${soy}. Vi que escribiste y tu consulta se quedó sin respuesta, mil disculpas. Cuéntame qué necesitas saber y te lo resuelvo ahora.`;
    case 'tuvo_visita':
      return `${hola}, ${soy}. Te escribo por la visita que teníamos el ${fechaVisita}: ¿cómo te fue, qué te pareció? Si no llegaste a ir o quieres verlo otra vez, lo coordinamos.`;
    case 'fue_a_la_visita':
      return `${hola}, ${soy}. Gracias por la visita del ${fechaVisita}. ¿Qué te pareció ${elProyecto}? Si quieres, vemos juntos qué lote te conviene y cómo separarlo.`;
    case 'no_asistio':
      return `${hola}, ${soy}. Teníamos una visita el ${fechaVisita} y no pudimos vernos. ¿Quieres que la pasemos a otro día? Dime cuál te queda mejor y lo coordinamos.`;
    case 'quiso_agendar':
      return `${hola}, ${soy}. Vi que querías ir a conocer ${elProyecto} y no llegamos a fijar el horario. ¿Qué día y a qué hora te queda mejor?`;
    case 'ya_conoce':
      return `${hola}, ${soy}. Vi que ya conoces la zona. ¿Te gustaría que te muestre los lotes disponibles en persona? Dime qué día te queda bien.`;
    case 'lo_iba_a_pensar':
      return `${hola}, ${soy}. ¿Pudiste conversarlo en casa? Si quieres, coordinamos una visita para que lo vean juntos, sin ningún compromiso.`;
    case 'pregunto_y_callo':
      return `${hola}, ${soy}. Vi tu consulta y quería asegurarme de que te quedó todo claro. ¿Tienes alguna duda? Si gustas, coordinamos una visita para que lo conozcas en persona.`;
    case 'otro_pedido':
      return `${hola}, te saluda ${duena}, asesora inmobiliaria en Ica. Vi tu mensaje y quiero ayudarte. Cuéntame qué estás buscando y con qué presupuesto, y te digo qué opciones hay.`;
    case 'ya_le_escribiste':
      return `${hola}, ${soy}. Te escribo para retomar lo que conversamos. ¿Cómo vas con la decisión? Cualquier duda, aquí estoy.`;
    case 'antiguo':
      return proyecto
        ? `${hola}, ${soy}. Hace un tiempo nos consultaste por el proyecto. ¿Sigues buscando un lote? Con gusto te cuento cómo va.`
        : `${hola}, ${soy}. Hace un tiempo nos escribiste por un lote. ¿Sigues buscando? Con gusto te cuento qué hay disponible.`;
    default:
      return `${hola}, ${soy}. Hace unos días pediste información y quería saber si pudiste revisarla. ¿Te gustaría ir a conocer ${elProyecto} en persona?`;
  }
}

/**
 * Las fotos, audios y ubicaciones se guardan con una marca para el modelo
 * ("[foto del comprador] El comprador escribió: …"). A la dueña eso no le dice
 * nada: se le muestra lo que pasó, en sus palabras.
 */
function sinMarcas(texto) {
  return String(texto || '')
    .replace(/\[nota de voz\]\s*\(todav[ií]a sin transcribir\)/gi, '(mandó un audio)')
    .replace(/\[nota de voz que no se pudo transcribir\][^"]*?(?=El comprador escribi|$)/gi, '(mandó un audio) ')
    .replace(/\[nota de voz\]\s*/gi, '(audio) ')
    .replace(/\[foto del comprador\]\s*/gi, '(mandó una foto) ')
    .replace(/\[sticker\][^"]*?(?=El comprador escribi|$)/gi, '(mandó un sticker) ')
    .replace(/\[ubicaci[oó]n compartida\][^"]*?(?=El comprador escribi|$)/gi, '(compartió su ubicación) ')
    .replace(/El comprador escribi[oó]:\s*"([^"]*)"?/gi, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

const MOTIVOS = {
  pidio_hablar: 'Pidió hablar contigo y nadie le escribió',
  sin_respuesta: 'Escribió y el agente no llegó a contestarle',
  tuvo_visita: 'Tenía visita y no se anotó cómo terminó',
  fue_a_la_visita: 'Fue a la visita: toca cerrar la venta',
  no_asistio: 'No fue a su visita: ofrécele otra fecha',
  quiso_agendar: 'Quiso ir a visitar y no quedó ningún horario',
  ya_conoce: 'Dice que ya conoce el proyecto o la zona',
  lo_iba_a_pensar: 'Dijo que lo iba a pensar o conversar en casa',
  pregunto_y_callo: 'Hizo preguntas y dejó de responder',
  otro_pedido: 'Pide otra cosa (alquiler, departamento o es propietario)',
  solo_la_ficha: 'Pidió información y no escribió más',
  ya_le_escribiste: 'Ya le escribiste tú: revisa si te respondió',
  antiguo: 'Consultó hace más de un mes y nadie le volvió a escribir',
};

// Qué tan arriba va cada caso si la conversación es reciente.
const PRIORIDAD = {
  pidio_hablar: 1, sin_respuesta: 1, tuvo_visita: 1, quiso_agendar: 1, ya_conoce: 1,
  fue_a_la_visita: 1, no_asistio: 1,
  lo_iba_a_pensar: 2, pregunto_y_callo: 2, otro_pedido: 2,
  solo_la_ficha: 3, ya_le_escribiste: 3, antiguo: 3,
};

// ── Los datos ───────────────────────────────────────────────────────

// El nombre de perfil vive en una columna que una base vieja puede no tener
// (sql/migraciones/2026-12-nombre-de-perfil.sql): sin ella, el reporte sale igual.
const COLUMNAS_MENSAJES = 'id, numero_telefono, remitente, contenido_mensaje, tipo_mensaje, recibido_en';
const traerMensajes = () => traerTodo('mensajes_whatsapp', `${COLUMNAS_MENSAJES}, nombre_perfil`, 'recibido_en')
  .catch(() => traerTodo('mensajes_whatsapp', COLUMNAS_MENSAJES, 'recibido_en'));

const [mensajes, visitas, proyectosFilas, compradores, configFila] = await Promise.all([
  traerMensajes(),
  traerTodo('visitas', '*', 'fecha_visita'),
  supabase.from('proyectos').select('nombre').eq('activo', true).order('orden'),
  traerTodo('compradores', 'numero_telefono, nombre, resumen', 'numero_telefono').catch(() => []),
  supabase.from('configuracion_agencia').select('*').order('id').limit(1).single(),
]);

const config = configFila.data || {};
const duena = (config.nombre_agencia || '').trim() || 'tu asesora';
const nombreDuena = duena.split(/\s+/)[0];
const numeroDuena = leerPreferencias(config).whatsapp;
const nombresDeProyectos = (proyectosFilas.data || []).map(p => p.nombre);
const memoria = new Map(compradores.map(c => [c.numero_telefono, c]));

const porNumero = new Map();
for (const m of mensajes) {
  if (TIPOS_INTERNOS.includes(m.tipo_mensaje)) continue;
  if (numeroDuena && normalizarNumero(m.numero_telefono) === numeroDuena) continue;
  if (!porNumero.has(m.numero_telefono)) porNumero.set(m.numero_telefono, []);
  porNumero.get(m.numero_telefono).push(m);
}

const hoyIca = enIca(new Date(AHORA).toISOString()).slice(0, 10);
const visitasVivas = visitas.filter(v => v.estado !== 'cancelada');
const visitasPorNumero = new Map();
for (const v of visitasVivas) {
  if (!visitasPorNumero.has(v.numero_telefono)) visitasPorNumero.set(v.numero_telefono, []);
  visitasPorNumero.get(v.numero_telefono).push(v);
}

// Los plantones se guardan como canceladas (la tabla no tiene otro estado), así
// que no están entre las vivas: se buscan aparte, el más reciente de cada uno.
const plantonPorNumero = new Map();
for (const v of visitas) {
  if (resultadoDe(v) === 'no_fue') plantonPorNumero.set(v.numero_telefono, v);
}

// Los tres casos que salen de una visita que ya pasó.
const DE_UNA_VISITA = ['tuvo_visita', 'fue_a_la_visita', 'no_asistio'];

const filas = [];
const fuera = { sin_numero: 0, dijo_que_no: 0, con_visita_agendada: 0, muy_antiguos: 0, ya_compraron: 0 };

for (const [numero, lista] of porNumero) {
  const delCliente = lista.filter(m => m.remitente === 'usuario');
  if (delCliente.length === 0) continue;

  const susVisitas = visitasPorNumero.get(numero) || [];
  const futura = susVisitas.find(v => String(v.fecha_visita).slice(0, 10) >= hoyIca);
  if (futura) { fuera.con_visita_agendada++; continue; }

  const pasada = [...susVisitas].reverse().find(v => String(v.fecha_visita).slice(0, 10) < hoyIca);

  // El plantón cuenta si es lo último que pasó con sus visitas: si después
  // volvió a agendar y fue, manda esa.
  const planton = plantonPorNumero.get(numero);
  const noFue = planton && (!pasada || String(planton.fecha_visita) > String(pasada.fecha_visita)) ? planton : null;
  // La visita de la que se habla en esta fila, si hubo alguna.
  const suVisita = noFue || pasada || null;
  const comoTermino = pasada && !noFue ? resultadoDe(pasada) : null;

  // Quien ya separó o compró no necesita que lo persigan.
  if (comoTermino === 'venta') { fuera.ya_compraron++; continue; }

  // A los que llegaron sin teléfono solo se les llega si lo dejaron al agendar.
  const enlaceBase = enlaceWhatsApp(numero, suVisita && suVisita.notas);
  if (!enlaceBase) { fuera.sin_numero++; continue; }

  const ultimoDelCliente = delCliente[delCliente.length - 1];
  const dias = diasDesde(ultimoDelCliente.recibido_en);

  const veredicto = evaluarConversacion(lista, { ahora: AHORA, nombres: [nombreDuena] });
  if (veredicto.motivo === 'dijo_que_no') { fuera.dijo_que_no++; continue; }

  const manual = [...lista].reverse().find(m => m.tipo_mensaje === 'manual');
  const leMandaronEnlace = lista.some(m => m.remitente !== 'usuario' && mandoEnlace(m.contenido_mensaje));
  const lePropusieron = lista.some(m => m.remitente !== 'usuario' && proponeVisita(m.contenido_mensaje));
  const dijoQueSi = (lePropusieron || leMandaronEnlace) && delCliente.some(m => aceptoVisita(m.contenido_mensaje));
  const situacion = situacionDe(lista);

  let caso;
  // Antes esto comparaba contra 'realizada' y 'no_asistio', dos estados que la
  // tabla no tiene: una visita ya cerrada habría seguido saliendo como "no se
  // anotó cómo terminó". No se notó porque nunca se había cerrado ninguna.
  if (noFue) caso = 'no_asistio';
  else if (pasada && comoTermino === 'fue') caso = 'fue_a_la_visita';
  else if (pasada) caso = 'tuvo_visita';
  else if (veredicto.motivo === 'la_lleva_la_asesora' || (manual && manual.recibido_en > ultimoDelCliente.recibido_en)) caso = 'ya_le_escribiste';
  else if (veredicto.motivo === 'pidio_una_persona') caso = 'pidio_hablar';
  else if (veredicto.motivo === 'quedo_sin_respuesta') caso = 'sin_respuesta';
  else if (veredicto.motivo === 'no_es_comprador') caso = 'otro_pedido';
  else if (situacion === 'eligiendo_horario' || dijoQueSi) caso = 'quiso_agendar';
  else if (delCliente.some(m => yaVisito(m.contenido_mensaje))) caso = 'ya_conoce';
  else caso = situacion;

  // La referencia de tiempo: la visita si la hubo, si no su último mensaje.
  const deUnaVisita = DE_UNA_VISITA.includes(caso);
  const diasDeReferencia = deUnaVisita ? diasDesde(`${suVisita.fecha_visita}-05:00`) : dias;
  if (diasDeReferencia > DIAS_MAXIMOS && !deUnaVisita) { fuera.muy_antiguos++; continue; }

  let prioridad = PRIORIDAD[caso] || 3;
  if (diasDeReferencia > DIAS_RECIENTE) {
    // Lo que fue urgente hace dos meses ya no lo es, pero sigue valiendo más
    // que alguien que solo pidió la ficha.
    prioridad = Math.min(3, prioridad + 1);
    if (['solo_la_ficha', 'pregunto_y_callo'].includes(caso)) caso = 'antiguo';
  }

  const ficha = memoria.get(numero) || {};
  const nombreCompleto = String((suVisita && suVisita.nombre_cliente) || ficha.nombre || '').trim();
  // El de su perfil de WhatsApp solo se muestra, marcado como tal: es un
  // apodo, y no va en el saludo del mensaje (ver server/utils/perfil.js).
  const perfil = [...delCliente].reverse().map(m => limpiarNombreDePerfil(m.nombre_perfil)).find(Boolean) || '';
  const proyecto = (suVisita && suVisita.proyecto_interes) || proyectoReciente(lista, nombresDeProyectos) || '';

  const mensaje = mensajePara(caso, {
    nombre: primerNombre(nombreCompleto),
    proyecto,
    duena,
    fechaVisita: suVisita ? fechaCorta(suVisita.fecha_visita) : '',
  });

  let motivo = MOTIVOS[caso];
  if (caso === 'tuvo_visita') motivo = `Tenía visita el ${fechaCorta(suVisita.fecha_visita)} y no se anotó cómo terminó`;
  if (caso === 'fue_a_la_visita') motivo = `Fue a la visita el ${fechaCorta(suVisita.fecha_visita)}: toca cerrar la venta`;
  if (caso === 'no_asistio') motivo = `No fue a su visita del ${fechaCorta(suVisita.fecha_visita)}: ofrécele otra fecha`;
  if (caso === 'ya_le_escribiste' && manual) motivo = `Ya le escribiste tú el ${fechaCorta(enIca(manual.recibido_en))}: revisa si te respondió`;

  filas.push({
    prioridad,
    caso,
    motivo,
    nombre: nombreCompleto || (perfil ? `${perfil} (perfil de WhatsApp)` : ''),
    telefono: enlaceBase.replace('https://wa.me/', '+'),
    proyecto,
    ultimo_mensaje: enIca(ultimoDelCliente.recibido_en),
    dias,
    mensajes_suyos: delCliente.length,
    que_busca: String(ficha.resumen || '').replace(/\s+/g, ' ').trim(),
    lo_ultimo_que_dijo: sinMarcas(dondeQuedo(lista)),
    mensaje,
    enlace: `${enlaceBase}?text=${encodeURIComponent(mensaje)}`,
  });
}

// Lo urgente primero; dentro de cada grupo, lo más reciente y lo más
// conversado. Se ordena por el día del calendario y no por horas contadas,
// para que coincida con la columna de días que muestra el Excel.
const elDia = (f) => f.ultimo_mensaje.slice(0, 10);
filas.sort((a, b) => (a.prioridad - b.prioridad)
  || elDia(b).localeCompare(elDia(a))
  || (b.mensajes_suyos - a.mensajes_suyos));

const proximas = visitasVivas
  .filter(v => String(v.fecha_visita).slice(0, 10) >= hoyIca)
  .map(v => ({
    fecha: String(v.fecha_visita).slice(0, 19),
    nombre: v.nombre_cliente || '',
    proyecto: v.proyecto_interes || '',
    notas: v.notas || '',
    enlace: enlaceWhatsApp(v.numero_telefono, v.notas) || '',
  }));

const salida = {
  generado: enIca(new Date(AHORA).toISOString()),
  duena,
  filas,
  proximas,
  fuera,
};

const carpeta = path.join(raiz, 'reportes');
fs.mkdirSync(carpeta, { recursive: true });
const rutaJson = path.join(carpeta, 'contactos.json');
fs.writeFileSync(rutaJson, JSON.stringify(salida, null, 2), 'utf8');

const cuenta = {};
for (const f of filas) cuenta[`${f.prioridad} · ${f.caso}`] = (cuenta[`${f.prioridad} · ${f.caso}`] || 0) + 1;
console.log(`Contactos en el reporte: ${filas.length}`);
for (const k of Object.keys(cuenta).sort()) console.log(`  ${k}: ${cuenta[k]}`);
console.log('Fuera del reporte:', fuera);
console.log(`Enlace más largo: ${Math.max(0, ...filas.map(f => f.enlace.length))} caracteres`);

if (process.argv.includes('--solo-datos')) process.exit(0);

const rutaExcel = path.join(carpeta, `Clientes por contactar - ${nombreDuena} - ${hoyIca}.xlsx`);

/**
 * La lista anterior, para no perder lo que la dueña anotó en ella.
 *
 * Con `--anterior <ruta>` se usa ese archivo (el que ella devolvió con sus
 * Estados y Notas). Si no, el más reciente de reportes/ que no sea el de hoy.
 * De ahí se copian Estado y Notas a las mismas personas, por número.
 */
function listaAnterior() {
  const i = process.argv.indexOf('--anterior');
  if (i > -1 && process.argv[i + 1]) return path.resolve(process.argv[i + 1]);
  const candidatos = fs.readdirSync(carpeta)
    .filter(n => /^Clientes por contactar - .+\.xlsx$/i.test(n) && n !== path.basename(rutaExcel))
    .map(n => path.join(carpeta, n))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  return candidatos[0] || null;
}

const anterior = listaAnterior();
if (anterior) console.log(`Estado y Notas desde: ${path.basename(anterior)}`);
const armado = spawnSync('python', [path.join(raiz, 'scripts', 'reporte_contactos.py'), rutaJson, rutaExcel, ...(anterior ? [anterior] : [])], {
  stdio: 'inherit',
});
process.exit(armado.status || 0);
