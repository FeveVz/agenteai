/**
 * Lo que el catálogo dice y ya no es verdad, o se contradice.
 *
 * El agente le dicta a cada comprador lo que está cargado, tal cual. El 2 de
 * diciembre la ficha de Torres de Parcona seguía diciendo «títulos previstos
 * para noviembre de 2026», y cuatro proyectos tenían dos precios al contado
 * en dos campos distintos (S/70,000 en uno y «desde S/59,900, reservando en
 * la visita» en otro): el agente dictaba el que agarraba. Nadie lo veía hasta
 * que un comprador lo repetía.
 *
 * Esto no corrige nada: arma la lista para que la dueña lo vea en su resumen.
 * Corregir es de ella, porque solo ella sabe la fecha nueva o cuál precio vale.
 */

const MESES = {
  enero: 1, febrero: 2, marzo: 3, abril: 4, mayo: 5, junio: 6, julio: 7, agosto: 8,
  setiembre: 9, septiembre: 9, octubre: 10, noviembre: 11, diciembre: 12,
};

// Solo cuenta como fecha vencida la que promete algo: una entrega, un título,
// una oferta que dura «hasta». Una fecha suelta en la descripción («lanzado
// en marzo de 2025») no es una promesa y no se reclama.
const PROMETE = /previst|entrega|t[ií]tulo|hasta|vence|v[aá]lid|vigente|inicia|empieza|estar[aá]n?\b|ser[aá]n?\b|lista|listo/i;

const FECHA = new RegExp(`\\b(${Object.keys(MESES).join('|')})(?:\\s+(?:de|del))?\\s+(20\\d\\d)\\b`, 'gi');

// Campos que el agente le lee al comprador. `promocion` no entra en los
// precios: una promoción separada, con su condición, no es una contradicción.
const CAMPOS_CON_FECHAS = ['estado_comercial', 'entrega_titulo', 'precio_desde', 'financiamiento', 'promocion', 'descripcion', 'caracteristicas'];
const CAMPOS_CON_PRECIO = ['precio_desde', 'financiamiento'];

/** «Urbanización Torres de Parcona» → «Torres de Parcona». Para leer en WhatsApp. */
function nombreCorto(nombre) {
  return String(nombre || '').replace(/^(condominio\s+(campestre\s+)?|urbanizaci[oó]n\s+)/i, '').trim() || String(nombre || '');
}

/** La frase que contiene la posición, cortada en puntos, punto y coma o saltos. */
function fraseAlrededor(texto, desde, hasta) {
  const antes = texto.slice(0, desde);
  const inicio = Math.max(antes.lastIndexOf('.'), antes.lastIndexOf(';'), antes.lastIndexOf('\n')) + 1;
  const resto = texto.slice(hasta);
  const corte = resto.search(/[.;\n]/);
  const fin = corte === -1 ? texto.length : hasta + corte;
  return texto.slice(inicio, fin).replace(/\s+/g, ' ').trim();
}

/** Las fechas «mes de año» de un texto, con la frase donde están. */
function fechasDelTexto(texto) {
  const t = String(texto || '');
  return [...t.matchAll(FECHA)].map((m) => ({
    mes: MESES[m[1].toLowerCase()],
    anio: Number(m[2]),
    frase: fraseAlrededor(t, m.index, m.index + m[0].length),
  }));
}

// Los miles van con coma o punto, nunca con espacio: «S/70,000 144 m²» son
// dos números, no 70,000,144.
const UN_MONTO = /S\/\s?\.?\s?(\d{1,3}(?:[.,]\d{3})+|\d+)(?:[.,]\d{1,2})?(?!\d)/i;
const aNumero = (s) => Number(String(s).replace(/[.,]/g, ''));
const soles = (n) => `S/${n.toLocaleString('en-US')}`;

/** Los precios al contado que da un texto, con lo que dice al lado. */
function preciosAlContado(texto) {
  const t = String(texto || '');
  const salida = [];
  for (const m of t.matchAll(/contado[^.\n;]{0,80}/gi)) {
    const tramo = m[0];
    const monto = tramo.match(UN_MONTO);
    if (!monto) continue;
    const n = aNumero(monto[1]);
    if (!n || n < 1000) continue;
    // La condición es lo que sigue al monto: «— hasta agotar stock, reservando en la visita».
    const despues = tramo.slice(tramo.indexOf(monto[0]) + monto[0].length).replace(/^[\s—–\-,:]+/, '').trim();
    salida.push({ monto: n, condicion: despues });
  }
  return salida;
}

function antesQue(a, b) {
  return a.anio < b.anio || (a.anio === b.anio && a.mes < b.mes);
}

/**
 * Revisa el catálogo contra la fecha de hoy.
 *
 * @param proyectos  filas de `proyectos` (solo se miran las activas)
 * @param hoy        'YYYY-MM-DD' en hora de Perú
 * @returns {{ vencidas: object[], esteMes: object[], precios: object[] }}
 */
function revisarCatalogo(proyectos, hoy) {
  const ahora = { anio: Number(String(hoy).slice(0, 4)), mes: Number(String(hoy).slice(5, 7)) };
  const vencidas = [];
  const esteMes = [];
  const precios = [];

  for (const p of proyectos || []) {
    if (p.activo === false) continue;
    const proyecto = nombreCorto(p.nombre);

    const vistas = new Set();
    for (const campo of CAMPOS_CON_FECHAS) {
      for (const f of fechasDelTexto(p[campo])) {
        if (!PROMETE.test(f.frase)) continue;
        const clave = `${f.frase}|${f.mes}|${f.anio}`;
        if (vistas.has(clave)) continue;
        vistas.add(clave);
        const item = { proyecto, campo, frase: f.frase, mes: f.mes, anio: f.anio };
        if (antesQue(f, ahora)) vencidas.push(item);
        else if (f.anio === ahora.anio && f.mes === ahora.mes) esteMes.push(item);
      }
    }

    const vistos = new Map();
    for (const campo of CAMPOS_CON_PRECIO) {
      for (const precio of preciosAlContado(p[campo])) {
        if (!vistos.has(precio.monto)) vistos.set(precio.monto, precio);
      }
    }
    if (vistos.size > 1) {
      const lista = [...vistos.values()].sort((a, b) => b.monto - a.monto);
      precios.push({ proyecto, montos: lista.map(x => x.monto), condiciones: lista.map(x => x.condicion) });
    }
  }

  return { vencidas, esteMes, precios };
}

const NOMBRE_DEL_MES = ['', 'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'setiembre', 'octubre', 'noviembre', 'diciembre'];

/** De qué habla la fecha, en una palabra: «títulos», «entrega» o «fecha». */
function deQueHabla(frase) {
  if (/t[ií]tulo/i.test(frase)) return 'títulos';
  if (/entrega/i.test(frase)) return 'entrega';
  return 'fecha';
}

/**
 * El bloque para el resumen de la dueña, o '' si no hay nada que revisar.
 *
 * Una línea por proyecto y una sola pregunta al final: se lee en el celular,
 * junto con las visitas del día, y WhatsApp corta pasados los 1600 caracteres.
 */
function bloqueDelCatalogo(revision) {
  const porProyecto = new Map();
  const de = (p) => {
    if (!porProyecto.has(p)) porProyecto.set(p, { fechas: new Map(), precios: null });
    return porProyecto.get(p);
  };

  for (const [lista, cuando] of [[revision.vencidas, 'ya pasó'], [revision.esteMes, 'vence este mes']]) {
    for (const v of lista) {
      const clave = `${NOMBRE_DEL_MES[v.mes]} ${v.anio} (${cuando})`;
      const fechas = de(v.proyecto).fechas;
      const temas = fechas.get(clave) || new Set();
      temas.add(deQueHabla(v.frase));
      fechas.set(clave, temas);
    }
  }
  for (const p of revision.precios) de(p.proyecto).precios = p.montos;

  if (!porProyecto.size) return '';

  const lineas = [...porProyecto.entries()].map(([proyecto, d]) => {
    const partes = [...d.fechas.entries()].map(([clave, temas]) => {
      const tema = [...temas].join(' y ');
      return `${tema.charAt(0).toUpperCase()}${tema.slice(1)} para ${clave}`;
    });
    if (d.precios) partes.push(`dos precios al contado: ${d.precios.map(soles).join(' y ')}`);
    return `• *${proyecto}:* ${partes.join('; ')}.`;
  });

  const preguntas = [];
  if (revision.vencidas.length || revision.esteMes.length) preguntas.push('cuáles son las fechas nuevas');
  if (revision.precios.length) preguntas.push('si el precio más bajo es la promoción de «reservando en la visita»');

  return [
    '📋 *Datos del catálogo para revisar* (el agente se los dice a los clientes tal cual):',
    ...lineas,
    `¿Me confirmas ${preguntas.join(' y ')}? Puedes corregirlo en el panel, en Proyectos; una promoción va en el campo «Promoción», con su condición.`,
  ].join('\n');
}

module.exports = {
  revisarCatalogo,
  bloqueDelCatalogo,
  fechasDelTexto,
  preciosAlContado,
  nombreCorto,
};
