/**
 * La primera respuesta a quien llega de un anuncio.
 *
 * Medido el 2 de diciembre sobre 253 personas: 215 abrieron con el texto que
 * arma el anuncio ("¡Hola! Quiero más información de…") y 106 no volvieron a
 * escribir después de la primera respuesta. Solo 7 llegaron a agendar.
 *
 * El prompt pide desde el 24 de setiembre que esa primera respuesta no pase
 * de 60 palabras. El modelo no lo cumple, y cada vez menos: en la semana del
 * 23 de noviembre se pasaron 49 de 58, con mediana de 92. Es el patrón de
 * siempre en este proyecto: la regla en prosa no se obedece.
 *
 * Y el largo importa. En el anuncio de Torres de Parcona (171 personas), con
 * una primera respuesta corta siguió conversando el 53%; con una larga, el
 * 29%. Cuando ese primer mensaje ya traía la inicial del 50%, respondió el
 * 45%; cuando no, el 60%.
 *
 * Esos números salen de mirar lo que pasó, no de un experimento: las
 * respuestas cortas pudieron tocarles a personas distintas. Por eso esto es
 * una prueba y no un reemplazo. A la mitad de los que llegan de un anuncio la
 * primera respuesta se la arma este archivo, con los datos del catálogo y sin
 * pasar por el modelo; a la otra mitad le contesta el modelo como siempre.
 * scripts/medir-apertura.mjs compara los dos grupos.
 *
 * La apertura corta lleva tres cosas: el nombre del proyecto, lo que la dueña
 * escribió en su descripción con el precio desde, y una pregunta. La inicial,
 * las cuotas y el precio al contado quedan para cuando pregunten.
 */

const crypto = require('node:crypto');
const { buscarPorNombre } = require('../utils/proyectos');

// 'mitad': la prueba. 'todos': ganó la corta. 'apagada': ganó el modelo.
// Se puede cambiar sin tocar el código con la variable APERTURA_CORTA.
const MODOS = ['mitad', 'todos', 'apagada'];
const pedido = String(process.env.APERTURA_CORTA || '').trim().toLowerCase();
const MODO = MODOS.includes(pedido) ? pedido : 'mitad';

// Desde cuándo corre la prueba. La medición solo cuenta a quien escribió
// después: los de antes recibieron todos la respuesta del modelo.
const PRUEBA_DESDE = '2026-12-03T05:00:00Z';

// El mismo tope que el prompt le pide al modelo para el primer mensaje.
const TOPE_DE_PALABRAS = 60;

const PREGUNTA = '¿Lo buscas para vivir o como inversión?';

// El texto que arma el anuncio, y nada más. Si la persona le agregó algo
// ("…de Hacienda Chacarilla cuanto es el costo"), eso ya es una pregunta y la
// contesta el modelo.
const DE_ANUNCIO = /^[¡!\s]*hola[!.,\s]*quiero m[aá]s informaci[oó]n\s+(?:de|del|sobre)\s+(?:(?:el|la|los|las)\s+)?(.+?)[\s.!]*$/i;

// "la Urbanización…", "el Condominio…". Si el nombre empieza con otra cosa
// va sin artículo, que suena bien con cualquier nombre propio.
const ARTICULOS = {
  urbanizacion: 'la', lotizacion: 'la', villa: 'la', quinta: 'la', hacienda: 'la',
  condominio: 'el', proyecto: 'el', edificio: 'el', conjunto: 'el', fundo: 'el',
};

function sinTildes(texto) {
  return String(texto || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

function contarPalabras(texto) {
  return String(texto || '').split(/\s+/).filter(Boolean).length;
}

/**
 * El proyecto por el que pregunta el anuncio, o null.
 *
 * Null también si el nombre calza con más de un proyecto: ante la duda
 * contesta el modelo, que puede preguntar.
 */
function proyectoDelAnuncio(mensaje, proyectos) {
  const m = DE_ANUNCIO.exec(String(mensaje || '').replace(/\s+/g, ' ').trim());
  if (!m) return null;

  const { coincidencias, ambiguo } = buscarPorNombre(proyectos || [], m[1]);
  return coincidencias.length === 1 && !ambiguo ? coincidencias[0] : null;
}

/** ¿Este mensaje tiene la forma del texto de un anuncio? No mira el catálogo. */
function pareceDeAnuncio(mensaje) {
  return DE_ANUNCIO.test(String(mensaje || '').replace(/\s+/g, ' ').trim());
}

/**
 * A qué grupo de la prueba pertenece un número: 'corta' o 'actual'.
 *
 * Sale del propio número y no de un sorteo guardado: así no hace falta una
 * columna nueva, la misma persona cae siempre en el mismo grupo, y la medición
 * puede recalcularlo meses después.
 */
function grupoDe(numero, modo = MODO) {
  if (modo === 'todos') return 'corta';
  if (modo === 'apagada') return 'actual';
  const byte = crypto.createHash('sha256').update(String(numero == null ? '' : numero)).digest()[0];
  return byte % 2 === 0 ? 'corta' : 'actual';
}

/**
 * Las oraciones de un texto. No corta después de una abreviatura: "Av. Los
 * Maestros" es una sola idea y partirla dejaría media dirección.
 */
function oraciones(texto) {
  const limpio = String(texto || '').replace(/\s+/g, ' ').trim();
  if (!limpio) return [];
  return limpio
    .split(/(?<=[.!?])(?<!\b(?:av|jr|urb|mz|lt|km|sr|sra|nro|dpto|psje|pje|cdra|aprox)\.)\s+/i)
    .map(o => o.trim())
    .filter(Boolean)
    .map(o => (/[.!?]$/.test(o) ? o : `${o}.`));
}

/** El primer precio que aparece: de "Desde S/65,000. Al contado S/60,000." sale "S/65,000". */
function primerPrecio(texto) {
  const m = String(texto || '').match(/(?:S\/\.?|US\$|\$)\s?\d[\d.,]*\d/);
  return m ? m[0].replace(/\s+/g, '') : null;
}

function queSeVende(tipo) {
  const t = sinTildes(tipo);
  if (/lote|terreno/.test(t)) return 'Lotes';
  if (/departamento/.test(t)) return 'Departamentos';
  if (/casa/.test(t)) return 'Casas';
  return 'Precios';
}

/**
 * La apertura corta de un proyecto, o null si el catálogo no da para armarla
 * (sin descripción y sin precio no hay nada que decir: contesta el modelo).
 */
function aperturaCorta(proyecto) {
  const nombre = String((proyecto && proyecto.nombre) || '').trim();
  if (!nombre) return null;

  const articulo = ARTICULOS[sinTildes(nombre).split(/\s+/)[0]] || '';
  const saludo = `¡Hola! 👋 Qué bueno que te interese ${articulo ? `${articulo} ` : ''}*${nombre}*.`;

  const precio = primerPrecio(proyecto.precio_desde);
  const lineaPrecio = precio ? `${queSeVende(proyecto.tipo)} desde *${precio}*.` : '';

  // De la descripción entra lo que quepa, oración por oración y en orden: un
  // dato cortado a la mitad es peor que un dato menos.
  let usadas = contarPalabras(saludo) + contarPalabras(lineaPrecio) + contarPalabras(PREGUNTA);
  const descripcion = [];
  for (const oracion of oraciones(proyecto.descripcion)) {
    const largo = contarPalabras(oracion);
    if (usadas + largo > TOPE_DE_PALABRAS) break;
    descripcion.push(oracion);
    usadas += largo;
  }

  if (descripcion.length === 0 && !lineaPrecio) return null;

  const cuerpo = descripcion.concat(lineaPrecio ? [lineaPrecio] : []).join(' ');
  return `${saludo}\n\n${cuerpo}\n\n${PREGUNTA}`;
}

/**
 * ¿Vale la pena ir a leer el catálogo para este turno? Se decide sin tocar la
 * base, para no sumarle una lectura a cada mensaje de cada conversación.
 */
function esCandidato({ numero, mensaje, historial }) {
  if (MODO === 'apagada') return false;
  // Solo el primer mensaje de alguien nuevo: quien vuelve a tocar el anuncio
  // semanas después ya tiene una conversación y merece que se la lean.
  if (Array.isArray(historial) && historial.length > 0) return false;
  return pareceDeAnuncio(mensaje) && grupoDe(numero) === 'corta';
}

/**
 * La apertura corta para este turno, o null si le toca al modelo.
 *
 * @param proyectos  Los proyectos activos, con nombre, tipo, descripcion y precio_desde.
 */
function aperturaParaEsteTurno({ numero, mensaje, historial, proyectos }) {
  if (!esCandidato({ numero, mensaje, historial })) return null;
  const proyecto = proyectoDelAnuncio(mensaje, proyectos);
  return proyecto ? aperturaCorta(proyecto) : null;
}

module.exports = {
  MODO,
  PRUEBA_DESDE,
  TOPE_DE_PALABRAS,
  PREGUNTA,
  proyectoDelAnuncio,
  pareceDeAnuncio,
  grupoDe,
  aperturaCorta,
  esCandidato,
  aperturaParaEsteTurno,
  contarPalabras,
};
