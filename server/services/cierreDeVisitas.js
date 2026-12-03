/**
 * Cerrar una visita contestando por WhatsApp.
 *
 * Medido el 2 de diciembre: siete visitas agendadas desde setiembre, seis ya
 * pasadas, y las siete seguían como "confirmada". El resumen de la mañana y
 * el cierre de la tarde le pedían a la dueña que entrara al panel a marcarlas
 * y nunca pasó, ni una vez. Sin ese dato no se sabe cuál visita se hizo, cuál
 * fue un plantón y cuál terminó en venta, que es para lo que existe todo lo
 * demás.
 *
 * Así que el cierre va a donde ella ya está: el mismo mensaje que le pregunta
 * cómo le fue le dice qué contestar, y con "fue", "no fue" o "separó" queda
 * anotado. Lo que escriba después se guarda en las notas con sus palabras.
 *
 * Tres decisiones:
 *
 *   1. El número con el que se contesta es el de la visita en la base, no la
 *      posición en la lista. La lista cambia cada vez que se cierra una, y
 *      con posiciones un "2 fue" contestado al mensaje de ayer caería sobre
 *      el cliente equivocado sin que nadie se entere.
 *   2. Sin número solo vale un mensaje de tres palabras o menos, y solo si hay
 *      UNA visita sin cerrar. "No llegó el resumen de ayer" empieza igual que
 *      un plantón y no puede cerrar la visita de nadie.
 *   3. No hace falta ninguna migración: el resultado va en el estado que la
 *      tabla ya admite y en las notas, con una marca que el reporte sabe leer.
 */

const { fechaHoyEnPeru, minutosDelDiaEnPeru } = require('../utils/fechas');

// Pasado este tiempo una visita sin cerrar deja de salir en los mensajes
// diarios: preguntar todos los días por una de hace tres meses es ruido.
const DIAS_QUE_SE_PREGUNTAN = 60;

// Con el número se puede cerrar o corregir cualquiera de este período.
const DIAS_QUE_SE_PUEDEN_CORREGIR = 120;

const RESULTADOS = {
  fue: { estado: 'completada', nota: 'fue a la visita', dicho: 'fue a la visita' },
  // La tabla no tiene un estado para el plantón. Va como cancelada, que es lo
  // que libera el horario, y la nota dice que no fue una cancelación avisada.
  no_fue: { estado: 'cancelada', nota: 'no asistió', dicho: 'no asistió' },
  venta: { estado: 'completada', nota: 'fue y cerró (separó o compró)', dicho: 'fue y cerró 🎉' },
};

const DIAS_CORTOS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];

// ── Leer lo que ella escribió ───────────────────────────────────────

// Qué pasó, sobre el texto ya sin tildes y en minúsculas. El orden importa:
// "no fue" contiene "fue", así que la negativa se prueba primero.
//   grupo 1: no asistió · grupo 2: cerró la venta · grupo 3: asistió
const RESULTADO = /(no (?:fue|vino|llego|asistio|se presento|aparecio|pudo (?:ir|venir|llegar))|falto|cancelo)|(separo|compro|reservo|cerro|firmo)|(fue|vino|llego|asistio|se presento|visito)/;

const CON_VENTA = /(?:^|[^a-z])(?:separo|compro|reservo|cerro|firmo)(?![a-z])/;

// Un saludo o un "ok" adelante no cambia nada: "Hola, la 10 sí fue".
const RELLENO = '(?:(?:hola|buenas tardes|buenas noches|buenos dias|buen dia|buenas|ok|listo|ya|mira)[\\s,.!]*)*';

// "10 fue", "la 10 no vino", "#6: separó". El número tiene que abrir la frase:
// en "a las 10 fue la reunión" el 10 es una hora, no una visita.
const POR_NUMERO = new RegExp(
  `(?:^${RELLENO}|[\\n,;.]|\\by\\b)\\s*(?:la |el |visita |numero |nro\\.? ?|n[°º] ?|#)*(\\d{1,6})\\s*[:.)-]?\\s*(?:si,? |ya )?(?:${RESULTADO.source})(?![a-z])`,
  'g',
);

const SOLO_EL_RESULTADO = new RegExp(`^(?:si |ya |pues )*(?:${RESULTADO.source})(?: gracias| pues| nomas)?$`);

/**
 * Minúsculas y sin tildes, con el MISMO largo que el original.
 *
 * El largo importa: las frases se buscan sobre el texto plano y el comentario
 * se recorta del original con las mismas posiciones, para guardarlo como ella
 * lo escribió. Si una tilde cambiara el largo, el recorte saldría corrido.
 */
function aplanar(texto) {
  const original = String(texto == null ? '' : texto).normalize('NFC');
  let plano = '';
  for (let i = 0; i < original.length; i++) {
    const letra = original[i];
    const base = letra.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    plano += base.length === 1 ? base : letra;
  }
  return { original, plano };
}

function cualResultado(grupos) {
  if (grupos[0]) return 'no_fue';
  if (grupos[1]) return 'venta';
  return 'fue';
}

/** El primer nombre de la visita, como se compara: sin tildes y solo letras. */
function primerNombre(visita) {
  const palabra = aplanar(visita && visita.nombre_cliente).plano.trim().split(/\s+/)[0] || '';
  return /^[a-z]{3,}$/.test(palabra) ? palabra : '';
}

function limpiarComentario(texto) {
  return String(texto || '')
    .replace(/\s+/g, ' ')
    .replace(/ · /g, ', ')
    .replace(/^[\s,.;:–—-]+/, '')
    .replace(/^y\s+/i, '')
    .replace(/[\s,;:–—-]+$/, '')
    .slice(0, 280)
    .trim();
}

/** La hora de Ica como se guarda la fecha de una visita: "2026-12-02T18:30". */
function ahoraEnIca() {
  const minutos = minutosDelDiaEnPeru();
  return `${fechaHoyEnPeru()}T${String(Math.floor(minutos / 60)).padStart(2, '0')}:${String(minutos % 60).padStart(2, '0')}`;
}

function diasAtras(fecha, dias) {
  return new Date(new Date(`${fecha}T12:00:00Z`).getTime() - dias * 86400000).toISOString().slice(0, 10);
}

/** ¿Ya pasó su hora y nadie anotó cómo terminó? */
function estaSinCerrar(visita, ahora = ahoraEnIca()) {
  return ['pendiente', 'confirmada'].includes(visita.estado)
    && String(visita.fecha_visita || '').slice(0, 16) < ahora;
}

/** Las que se le preguntan a la dueña: sin cerrar y no tan viejas, la más reciente primero. */
function sinCerrarParaPreguntar(visitas, ahora = ahoraEnIca()) {
  const desde = diasAtras(ahora.slice(0, 10), DIAS_QUE_SE_PREGUNTAN);
  return (visitas || [])
    .filter(v => estaSinCerrar(v, ahora) && String(v.fecha_visita).slice(0, 10) >= desde)
    .sort((a, b) => String(b.fecha_visita).localeCompare(String(a.fecha_visita)));
}

/**
 * Qué visitas está cerrando con este mensaje.
 *
 * @param texto    Lo que escribió la dueña.
 * @param visitas  Las visitas que ya pasaron (cualquier estado: con el número
 *                 también se corrige una que se cerró mal).
 * @returns null si el mensaje no habla de cerrar nada; si no,
 *          { ordenes: [{ visita, resultado, comentario }], desconocidas: [números],
 *            repetidos: [nombres], faltaCual: boolean }
 */
function interpretarCierre(texto, visitas, ahora = ahoraEnIca()) {
  const { original, plano } = aplanar(texto);
  if (!RESULTADO.test(plano)) return null;

  const pasadas = (visitas || []).filter(v => String(v.fecha_visita || '').slice(0, 16) < ahora);
  const abiertas = sinCerrarParaPreguntar(pasadas, ahora);

  const hallazgos = [];
  const desconocidas = [];
  const repetidos = [];

  // 1. Por número.
  for (const m of plano.matchAll(POR_NUMERO)) {
    const id = Number(m[1]);
    const visita = pasadas.find(v => Number(v.id) === id);
    if (!visita) { desconocidas.push(id); continue; }
    hallazgos.push({ visita, resultado: cualResultado(m.slice(2, 5)), desde: m.index, hasta: m.index + m[0].length });
  }

  // 2. Por nombre: "Leydi sí fue", "Gean Romano no vino". Solo entre las que
  //    están sin cerrar, y solo si ese nombre no se repite entre ellas.
  const porNombre = new Map();
  for (const v of abiertas) {
    const nombre = primerNombre(v);
    if (!nombre) continue;
    if (!porNombre.has(nombre)) porNombre.set(nombre, []);
    porNombre.get(nombre).push(v);
  }

  for (const [nombre, suyas] of porNombre) {
    const patron = new RegExp(
      `(?:^|[^a-z])${nombre}(?![a-z])(?:\\s+[a-z]+){0,2}?\\s*[:,-]?\\s*(?:si,? |ya )?(?:${RESULTADO.source})(?![a-z])`,
      'g',
    );
    for (const m of plano.matchAll(patron)) {
      if (suyas.length > 1) { if (!repetidos.includes(nombre)) repetidos.push(nombre); continue; }
      if (hallazgos.some(h => h.visita.id === suyas[0].id)) continue;
      hallazgos.push({ visita: suyas[0], resultado: cualResultado(m.slice(1, 4)), desde: m.index, hasta: m.index + m[0].length });
    }
  }

  // 3. Sin decir cuál: solo un mensaje mínimo ("fue", "no vino", "sí separó").
  let faltaCual = false;
  if (!hallazgos.length && !desconocidas.length && !repetidos.length) {
    const palabras = plano.replace(/[^a-z0-9\s]/g, ' ').trim().split(/\s+/).filter(Boolean);
    const m = palabras.length <= 3 ? SOLO_EL_RESULTADO.exec(palabras.join(' ')) : null;
    if (!m) return null;
    if (abiertas.length === 0) return null;
    if (abiertas.length > 1) faltaCual = true;
    else hallazgos.push({ visita: abiertas[0], resultado: cualResultado(m.slice(1, 4)), desde: 0, hasta: original.length });
  }

  // El comentario de cada una es lo que escribió hasta la siguiente.
  hallazgos.sort((a, b) => a.desde - b.desde);
  const ordenes = new Map();
  hallazgos.forEach((h, i) => {
    const fin = i + 1 < hallazgos.length ? hallazgos[i + 1].desde : original.length;
    const comentario = limpiarComentario(original.slice(h.hasta, fin));
    const resultado = h.resultado === 'fue' && CON_VENTA.test(aplanar(comentario).plano) ? 'venta' : h.resultado;
    // Si nombra dos veces la misma, vale lo último que dijo.
    ordenes.set(h.visita.id, { visita: h.visita, resultado, comentario });
  });

  return { ordenes: [...ordenes.values()], desconocidas, repetidos, faltaCual };
}

// ── Decírselo ───────────────────────────────────────────────────────

/** "Urbanización Torres de Parcona" → "Torres de Parcona", que es como lo dice la gente. */
function nombreCorto(proyecto) {
  return String(proyecto || '').replace(/^(urbanizaci[oó]n|condominio campestre|condominio)\s+/i, '').trim();
}

/** "hoy a las 16:00", "ayer a las 10:30", "dom 29/11". */
function cuandoFue(fechaVisita, hoy = fechaHoyEnPeru()) {
  const texto = String(fechaVisita || '');
  const fecha = texto.slice(0, 10);
  const hora = texto.slice(11, 16);

  if (fecha === hoy) return `hoy a las ${hora}`;
  if (fecha === diasAtras(hoy, 1)) return `ayer a las ${hora}`;

  const dia = new Date(`${fecha}T12:00:00Z`);
  if (Number.isNaN(dia.getTime())) return fecha;
  return `${DIAS_CORTOS[dia.getUTCDay()]} ${dia.getUTCDate()}/${dia.getUTCMonth() + 1}`;
}

function quien(visita) {
  return String(visita.nombre_cliente || '').trim() || 'Sin nombre';
}

function lineaSinCerrar(visita, hoy) {
  const proyecto = nombreCorto(visita.proyecto_interes);
  return `*${visita.id}* · ${quien(visita)}${proyecto ? ` — ${proyecto}` : ''} (${cuandoFue(visita.fecha_visita, hoy)})`;
}

/**
 * El bloque que va en el resumen de la mañana y en el cierre de la tarde.
 * Cadena vacía si no hay nada que cerrar.
 */
function bloqueSinCerrar(sinCerrar, { maximo = 6, hoy = fechaHoyEnPeru() } = {}) {
  const lista = sinCerrar || [];
  if (lista.length === 0) return '';

  if (lista.length === 1) {
    const v = lista[0];
    const proyecto = nombreCorto(v.proyecto_interes);
    return `*¿Cómo te fue con ${quien(v)}?* Tenía visita ${cuandoFue(v.fecha_visita, hoy)}${proyecto ? ` en ${proyecto}` : ''} `
      + 'y sigue sin cerrar.\nRespóndeme *fue*, *no fue* o *separó* y lo dejo anotado.';
  }

  const visibles = lista.slice(0, maximo);
  const resto = lista.length - visibles.length;
  const [a, b] = visibles;

  return [
    `*Visitas sin cerrar (${lista.length})*`,
    ...visibles.map(v => lineaSinCerrar(v, hoy)),
    resto > 0 ? `…y ${resto} más.` : '',
    `Respóndeme con el número y qué pasó: *${a.id} fue*, *${a.id} no fue* o *${a.id} separó*. `
      + `Puedes mandar varias juntas: *${a.id} fue, ${b.id} no fue*.`,
  ].filter(Boolean).join('\n');
}

/** Lo que se le contesta después de anotar. */
function textoDeConfirmacion({ hechas = [], fallidas = [], desconocidas = [], repetidos = [], faltaCual = false, quedan = [] }, hoy = fechaHoyEnPeru()) {
  const partes = [];

  if (hechas.length) {
    partes.push(['Anotado ✅'].concat(hechas.map((o) => {
      const proyecto = nombreCorto(o.visita.proyecto_interes);
      return `• ${quien(o.visita)}${proyecto ? ` (${proyecto})` : ''}: *${RESULTADOS[o.resultado].dicho}*`;
    })).join('\n'));
  }

  if (fallidas.length) {
    partes.push(`No pude guardar la de ${fallidas.map(o => quien(o.visita)).join(', ')}. Mándamelo de nuevo en un rato.`);
  }

  if (desconocidas.length) {
    partes.push(desconocidas.length === 1
      ? `No encontré ninguna visita con el número ${desconocidas[0]}.`
      : `No encontré visitas con los números ${desconocidas.join(', ')}.`);
  }

  if (repetidos.length) {
    partes.push(`Hay más de una visita sin cerrar a nombre de ${repetidos.map(n => n.charAt(0).toUpperCase() + n.slice(1)).join(' y ')}: dime el número.`);
  }

  if (faltaCual) partes.push('¿De cuál? Tengo más de una sin cerrar.');

  if (quedan.length) {
    partes.push(bloqueSinCerrar(quedan, { hoy }));
  } else if (hechas.length) {
    partes.push('No te queda ninguna visita sin cerrar. 🙌');
  }

  if (hechas.length) {
    const ejemplo = hechas[0];
    const contrario = ejemplo.resultado === 'no_fue' ? 'fue' : 'no fue';
    partes.push(`Si anoté algo mal, corrígelo con el número: *${ejemplo.visita.id} ${contrario}*.`);
  }

  return partes.join('\n\n');
}

// ── La base ─────────────────────────────────────────────────────────

/** Las visitas de los últimos meses, hasta hoy. */
async function leerVisitasRecientes(supabase) {
  const hoy = fechaHoyEnPeru();
  const { data, error } = await supabase
    .from('visitas')
    .select('*')
    .gte('fecha_visita', `${diasAtras(hoy, DIAS_QUE_SE_PUEDEN_CORREGIR)}T00:00:00`)
    .lte('fecha_visita', `${hoy}T23:59:59`)
    .order('fecha_visita', { ascending: false });
  if (error) throw error;
  return data || [];
}

/** Las que hay que preguntarle hoy. */
async function leerSinCerrar(supabase) {
  return sinCerrarParaPreguntar(await leerVisitasRecientes(supabase));
}

/** Las notas con el resultado puesto. Si ya tenían uno, se reemplaza: es una corrección. */
function notasConResultado(notas, resultado, comentario) {
  const partes = String(notas == null ? '' : notas).split(' · ')
    .map(p => p.trim())
    .filter(p => p && !/^Resultado:/i.test(p));
  partes.push(`Resultado: ${RESULTADOS[resultado].nota}${comentario ? ` — ${comentario}` : ''}`);
  return partes.join(' · ');
}

async function guardarCierre(supabase, { visita, resultado, comentario }) {
  const { error } = await supabase
    .from('visitas')
    .update({ estado: RESULTADOS[resultado].estado, notas: notasConResultado(visita.notas, resultado, comentario) })
    .eq('id', visita.id);
  if (error) console.error(`[Visitas] No se pudo cerrar la visita ${visita.id}:`, error.message);
  return !error;
}

/**
 * Cómo terminó una visita, leído de lo que quedó guardado.
 * 'fue' | 'no_fue' | 'venta' | null (todavía no se sabe, o se canceló antes).
 */
function resultadoDe(visita) {
  const notas = String((visita && visita.notas) || '');
  if (/Resultado: fue y cerr/i.test(notas)) return 'venta';
  if (/Resultado: no asisti/i.test(notas)) return 'no_fue';
  if (visita && visita.estado === 'completada') return 'fue';
  return null;
}

/**
 * Atiende el mensaje de la dueña si está cerrando visitas.
 *
 * @returns el texto para contestarle, o null si el mensaje era otra cosa (un
 *          👍, un "hola"): ahí sigue el camino de siempre, el resumen.
 */
async function atenderCierre(supabase, texto) {
  // Antes de ir a la base: la mayoría de sus mensajes son un 👍.
  if (!RESULTADO.test(aplanar(texto).plano)) return null;

  const visitas = await leerVisitasRecientes(supabase);
  const leido = interpretarCierre(texto, visitas);
  if (!leido) return null;

  const hechas = [];
  const fallidas = [];
  for (const orden of leido.ordenes) {
    (await guardarCierre(supabase, orden) ? hechas : fallidas).push(orden);
  }

  const cerradas = new Map(hechas.map(o => [o.visita.id, RESULTADOS[o.resultado].estado]));
  const quedan = sinCerrarParaPreguntar(
    visitas.map(v => (cerradas.has(v.id) ? { ...v, estado: cerradas.get(v.id) } : v)),
  );

  for (const o of hechas) {
    console.log(`[Visitas] La dueña cerró la visita ${o.visita.id}: ${o.resultado}${o.comentario ? ' (con comentario)' : ''}`);
  }

  return textoDeConfirmacion({
    hechas, fallidas, quedan,
    desconocidas: leido.desconocidas, repetidos: leido.repetidos, faltaCual: leido.faltaCual,
  });
}

module.exports = {
  RESULTADOS,
  DIAS_QUE_SE_PREGUNTAN,
  interpretarCierre,
  estaSinCerrar,
  sinCerrarParaPreguntar,
  bloqueSinCerrar,
  textoDeConfirmacion,
  notasConResultado,
  resultadoDe,
  leerSinCerrar,
  atenderCierre,
  nombreCorto,
  cuandoFue,
};
