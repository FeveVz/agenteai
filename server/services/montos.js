/**
 * Los montos que el agente escribe, contra los del proyecto del que habla.
 *
 * Medido el 5 de diciembre sobre las 160 respuestas con montos desde el 15 de
 * octubre: comparar cada monto contra el catálogo entero no encuentra nada,
 * porque el error real es otro. El 28 de noviembre el agente le dijo a un
 * comprador de Torres de Parcona «30% de inicial (S/19,500) y cuotas de hasta
 * S/1,060». Esos números existen, pero son de Pecano Real y Trébol Club; en
 * Torres la inicial es del 50%. Un monto válido en el proyecto equivocado.
 *
 * Por eso cada monto se mira contra el proyecto que la frase nombra. Pasan:
 * los montos que están en ese proyecto (sus campos y las correcciones que lo
 * nombran), los que dijo el propio comprador en la conversación, y las cuentas
 * hechas con esos números: la diferencia entre dos («descuento de S/5,000 al
 * contado», que es S/65,000 menos S/60,000) y un porcentaje que el mismo
 * proyecto menciona.
 *
 * Las funciones de acá no tocan la base ni el modelo: se prueban solas.
 */

const { palabrasDeProyectos, sinTildes } = require('./aprendizaje');

// Los miles van con coma o punto. «S/70,000 144 m²» son dos números.
const MONTO = /S\/\s?\.?\s?(\d{1,3}(?:[.,]\d{3})+|\d+)(?:[.,]\d{1,2})?(?!\d)|(\d{1,3})\s?mil\s+soles/gi;

/** Los montos en soles de un texto, desde S/100 (lo de abajo no es un precio). */
function montosDe(texto) {
  return [...String(texto || '').matchAll(MONTO)]
    .map(m => (m[1] ? Number(m[1].replace(/[.,]/g, '')) : Number(m[2]) * 1000))
    .filter(n => n >= 100);
}

function porcentajesDe(texto) {
  return [...String(texto || '').matchAll(/(\d{1,2})\s?%/g)].map(m => Number(m[1])).filter(n => n > 0 && n < 100);
}

const CAMPOS = ['precio_desde', 'financiamiento', 'promocion', 'reserva', 'descripcion', 'caracteristicas', 'estado_comercial', 'area_desde', 'bonos'];

/**
 * Lo que vale para cada proyecto: sus montos y sus porcentajes.
 *
 * @param proyectos     filas de `proyectos`
 * @param correcciones  filas de `correcciones` (se lee `debio_decir`)
 */
function conocidosPorProyecto(proyectos, correcciones = []) {
  const nombres = (proyectos || []).map(p => p.nombre);
  const palabras = palabrasDeProyectos(nombres);
  const mapa = new Map();

  for (const p of proyectos || []) {
    const propias = palabras.find(x => x.nombre === p.nombre);
    const delProyecto = (texto) => propias && propias.palabras.some(w => sinTildes(texto).includes(w));
    const textos = [
      ...CAMPOS.map(c => p[c]),
      ...correcciones.map(c => c.debio_decir).filter(delProyecto),
    ].filter(Boolean).join(' \n ');
    mapa.set(p.nombre, { montos: new Set(montosDe(textos)), porcentajes: new Set(porcentajesDe(textos)) });
  }
  return { mapa, palabras };
}

/** ¿Este monto sale de los datos del proyecto, o de una cuenta con ellos? */
function montoValido(n, conocidos, delCliente) {
  if (conocidos.montos.has(n) || delCliente.has(n)) return true;
  const lista = [...conocidos.montos];
  for (const a of lista) {
    for (const b of lista) if (a > b && a - b === n) return true;
    for (const pct of conocidos.porcentajes) if (Math.round(a * pct / 100) === n) return true;
  }
  return false;
}

/** El texto partido en frases, sin perder los saltos de línea. */
function frasesDe(texto) {
  return String(texto || '').split(/(?<=[.!?\n])\s+/).filter(f => f.trim());
}

/**
 * Las frases con montos que no son del proyecto que nombran.
 *
 * Una frase sin proyecto hereda el último que se nombró antes en la misma
 * respuesta («En Torres de Parcona el precio es S/60,000. La inicial es…»).
 * Si una frase nombra dos proyectos no se juzga: no hay forma de saber a cuál
 * va cada número.
 *
 * @returns {{ proyecto: string, montos: number[], frase: string }[]}
 */
function revisarMontos(texto, { proyectos = [], correcciones = [], montosDelCliente = [] } = {}) {
  if (!montosDe(texto).length || !proyectos.length) return [];
  const { mapa, palabras } = conocidosPorProyecto(proyectos, correcciones);
  const delCliente = new Set(montosDelCliente);

  const problemas = [];
  let actual = null;
  for (const frase of frasesDe(texto)) {
    const plana = ` ${sinTildes(frase)} `;
    const nombrados = palabras
      .filter(p => p.palabras.some(w => new RegExp(`[^a-zñ]${w}[^a-zñ]`).test(plana)))
      .map(p => p.nombre);
    if (nombrados.length === 1) actual = nombrados[0];
    else if (nombrados.length > 1) actual = null;

    const montos = montosDe(frase);
    if (!montos.length || !actual || !mapa.has(actual)) continue;
    const malos = montos.filter(n => !montoValido(n, mapa.get(actual), delCliente));
    if (malos.length) problemas.push({ proyecto: actual, montos: malos, frase: frase.trim() });
  }
  return problemas;
}

const soles = (n) => `S/${n.toLocaleString('en-US')}`;

/** La nota para que el modelo reescriba su borrador. */
function pedidoDeCorreccion(problemas) {
  const detalle = problemas
    .map(p => `${p.montos.map(soles).join(', ')} para ${p.proyecto}`)
    .join('; ');
  return 'REVISA TU BORRADOR ANTES DE ENVIARLO. Pusiste '
    + `${detalle}, y esos montos no están en los datos de ese proyecto (son de otro, o no existen). `
    + 'Reescribe la respuesta completa usando solo los montos de ese proyecto, tal como los da consultar_proyectos. '
    + 'Si el dato que te piden no está, di que lo confirma un asesor. Devuelve solo el mensaje para el cliente.';
}

/**
 * Último recurso, si la reescritura sigue mal: se sacan las frases con montos
 * ajenos y se avisa que esos números los confirma un asesor.
 */
function quitarFrases(texto, problemas) {
  const malas = new Set(problemas.map(p => p.frase));
  const proyectos = [...new Set(problemas.map(p => p.proyecto))];
  const queda = frasesDe(texto).filter(f => !malas.has(f.trim())).join(' ').replace(/[ \t]+\n/g, '\n').trim();
  const aviso = `Los montos exactos de ${proyectos.join(' y ')} te los confirma un asesor.`;
  return queda ? `${queda}\n\n${aviso}` : aviso;
}

module.exports = {
  montosDe,
  revisarMontos,
  conocidosPorProyecto,
  montoValido,
  pedidoDeCorreccion,
  quitarFrases,
};
