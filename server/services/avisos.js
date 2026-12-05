/**
 * Los avisos a la dueña del negocio.
 *
 * Existe por dos conversaciones reales.
 *
 * El 29 de noviembre una compradora agendó por chat una visita para esa misma
 * tarde. A las 19:32 escribió "Buenas noches, ya estoy aquí en las torres", y
 * cinco minutos después: "Una consulta. ¿La visita la tenía que hacer yo
 * sola?". No había nadie. Semanas antes, a otro comprador, Pamela le había
 * tenido que escribir: "disculpa, no recibí la alerta de la visita el día de
 * ayer".
 *
 * La única alerta que existía era un correo, y Resend los rechazó TODOS desde
 * el primer día con un 403: la cuenta es de otra persona, el remitente es el
 * dominio de pruebas, y con eso solo entrega a la casilla del dueño de la
 * cuenta. Nadie lo vio porque el rechazo quedaba en un log que se borra a la
 * hora y el chequeo de salud decía "alertas_email: true" con solo encontrar
 * la clave.
 *
 * Y había un segundo agujero: diez compradores pidieron hablar con una
 * persona ("me puedes llamar", "quería comunicarme con Pamela") y ella se
 * enteró de dos. A los otros el agente les contestó que escribieran a un
 * correo, que no podía dar el número, o que "un asesor te va a contactar" —
 * una promesa que no quedaba anotada en ninguna parte.
 *
 * Tres decisiones salen de ahí:
 *
 *   1. El canal principal es el WhatsApp de la dueña, que es donde vive. El
 *      correo queda de segundo canal.
 *   2. Cada aviso queda escrito CON el resultado de cada canal. Uno que no se
 *      pudo entregar deja de ser invisible: sale en rojo en el panel.
 *   3. No depende de ninguna migración. Los avisos se guardan como filas de
 *      mensajes_whatsapp bajo un canal propio, y las preferencias en una
 *      columna que ya existía sin uso. Este proyecto tiene 25 columnas
 *      esperando hace meses que alguien corra un SQL: lo que dependa de un
 *      paso manual, acá no se enciende.
 */

const { obtenerSupabase } = require('../db');
const { enviarMensajeWhatsApp, enviarPlantillaWhatsApp } = require('./twilio');
const { enviarCorreo, construirHtmlAviso, construirHtml, separarRecojo } = require('./email');
const { fechaHoyEnPeru, minutosDelDiaEnPeru, formatearFechaCompleta } = require('../utils/fechas');
const { leerSinCerrar, bloqueSinCerrar, atenderCierre } = require('./cierreDeVisitas');
const { revisarCatalogo, bloqueDelCatalogo } = require('./catalogo');

// Los avisos viven en mensajes_whatsapp, pero no son de ningún comprador.
const CANAL_AVISOS = 'avisos';
const TIPO_AVISO = 'aviso';
// Lo que la dueña le escribe al agente desde su propio número.
const TIPO_DUENA = 'duena';
// Todo lo que lee conversaciones de compradores tiene que saltarse estos dos.
const TIPOS_INTERNOS = [TIPO_AVISO, TIPO_DUENA];

// WhatsApp deja escribirle a alguien durante 24 horas desde SU último mensaje.
//
// El margen es de dos minutos y no más. Empezó en media hora "para no mandar
// justo cuando se cierra", y eso rompía la cadena en el caso que más importa:
// si la dueña contesta el resumen de las 7:00 a los cinco minutos —que es lo
// que se le pide—, el resumen del día siguiente cae 23 h 55 min después de su
// mensaje. Con media hora de margen ese resumen no salía, y ella se quedaba
// sin avisos por haber hecho todo bien.
const MINUTOS_DE_VENTANA = 24 * 60 - 2;

// Con menos de esto por delante, cada aviso le recuerda que conteste.
const HORAS_PARA_RECORDAR = 4;

const TIPOS = {
  visita_nueva: { etiqueta: 'Visita agendada', urgente: true, apagable: true },
  cliente_te_necesita: { etiqueta: 'Piden hablar contigo', urgente: true, apagable: true },
  // No se puede apagar: es una persona parada en el terreno.
  cliente_en_el_lugar: { etiqueta: 'Un cliente te está esperando', urgente: true, apagable: false },
  // Tampoco: si el agente no contesta, la única que puede atender es ella.
  agente_sin_respuesta: { etiqueta: 'El agente no pudo contestar', urgente: true, apagable: false },
  resumen_diario: { etiqueta: 'Resumen de la mañana y cierre de la tarde', urgente: false, apagable: true },
  prueba: { etiqueta: 'Aviso de prueba', urgente: false, apagable: false },
};

const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

// ── Números ─────────────────────────────────────────────────────────

/** "960 912 186", "51960912186" o "+51 960912186" → "+51960912186". Vacío si no es un número. */
function normalizarNumero(texto) {
  const digitos = String(texto == null ? '' : texto).replace(/\D/g, '');
  if (digitos.length === 9 && digitos.startsWith('9')) return `+51${digitos}`;
  if (digitos.length >= 10 && digitos.length <= 15) return `+${digitos}`;
  return '';
}

/** El enlace para abrirle el chat a un cliente, o null si no hay número. */
function enlaceWhatsApp(numero, notas) {
  const directo = normalizarNumero(numero);
  if (directo && !/^PE\./i.test(String(numero))) return `https://wa.me/${directo.slice(1)}`;

  // 1 de cada 13 contactos llega sin teléfono; la página de agenda le pide un
  // celular y lo deja en las notas.
  const enNotas = String(notas || '').match(/Celular de contacto:\s*([+\d\s]{9,16})/i);
  const deNotas = enNotas ? normalizarNumero(enNotas[1]) : '';
  return deNotas ? `https://wa.me/${deNotas.slice(1)}` : null;
}

// ── Preferencias ────────────────────────────────────────────────────

/**
 * Las preferencias de avisos.
 *
 * Viven como JSON en configuracion_agencia.webhook_url, una columna que
 * existía desde la plantilla original y que ningún código leía. No es el
 * nombre que uno elegiría, pero es la única forma de guardarlas sin una
 * migración, y todo el acceso pasa por estas dos funciones.
 */
function leerPreferencias(config) {
  let guardado = {};
  const crudo = config && config.webhook_url;
  if (typeof crudo === 'string' && crudo.trim().startsWith('{')) {
    try { guardado = JSON.parse(crudo) || {}; } catch { guardado = {}; }
  }

  const activos = {};
  for (const [tipo, def] of Object.entries(TIPOS)) {
    if (!def.apagable) continue;
    // Lo que nadie apagó, llega.
    activos[tipo] = !(guardado.activos && guardado.activos[tipo] === false);
  }

  return {
    whatsapp: normalizarNumero(guardado.whatsapp),
    // Si el agente le da ese número al cliente que pide hablar con ella.
    compartir_numero: guardado.compartir_numero !== false,
    activos,
  };
}

function serializarPreferencias(preferencias) {
  const p = preferencias || {};
  const activos = {};
  for (const [tipo, def] of Object.entries(TIPOS)) {
    if (def.apagable) activos[tipo] = !(p.activos && p.activos[tipo] === false);
  }
  return JSON.stringify({
    whatsapp: normalizarNumero(p.whatsapp),
    compartir_numero: p.compartir_numero !== false,
    activos,
  });
}

/** ¿Este mensaje viene del WhatsApp de la dueña? */
function esLaDuena(numero, config) {
  const suyo = leerPreferencias(config).whatsapp;
  return Boolean(suyo) && normalizarNumero(numero) === suyo;
}

// ── La ventana de 24 horas ──────────────────────────────────────────

/**
 * ¿Se le puede escribir ahora a este número?
 *
 * Fuera de la ventana WhatsApp descarta el mensaje, pero Twilio contesta que
 * lo aceptó: el fallo llega después y por otro lado. Por eso no se pregunta,
 * se calcula con lo que hay en la base.
 */
async function ventanaDeWhatsApp(supabase, numero) {
  if (!numero) return { abierta: false, cierra_en: null };

  const { data, error } = await supabase
    .from('mensajes_whatsapp')
    .select('recibido_en')
    .eq('numero_telefono', numero)
    .eq('remitente', 'usuario')
    .order('recibido_en', { ascending: false })
    .limit(1);

  if (error || !data || !data.length) return { abierta: false, cierra_en: null };

  const cierra = new Date(new Date(data[0].recibido_en).getTime() + MINUTOS_DE_VENTANA * 60 * 1000);
  return { abierta: cierra.getTime() > Date.now(), cierra_en: cierra.toISOString() };
}

// ── Guardar y leer ──────────────────────────────────────────────────

/** Solo letras, números y separadores: la clave va dentro de un LIKE. */
function limpiarClave(clave) {
  return String(clave == null ? '' : clave).replace(/[^A-Za-z0-9:+.-]/g, '-').slice(0, 120);
}

async function yaSeAviso(supabase, clave) {
  if (!clave) return false;
  const { data } = await supabase
    .from('mensajes_whatsapp')
    .select('id')
    .eq('tipo_mensaje', TIPO_AVISO)
    .like('respuesta_ia', `%"clave":"${clave}"%`)
    .limit(1);
  return Boolean(data && data.length);
}

function leerFila(fila) {
  let meta = {};
  try { meta = JSON.parse(fila.respuesta_ia || '{}') || {}; } catch { meta = {}; }

  const def = TIPOS[meta.tipo] || { etiqueta: 'Aviso', urgente: false };
  return {
    id: fila.id,
    tipo: meta.tipo || 'aviso',
    etiqueta: def.etiqueta,
    urgente: def.urgente,
    titulo: meta.titulo || '',
    cuerpo: meta.cuerpo || fila.contenido_mensaje || '',
    numero_cliente: meta.cliente || null,
    enlace_cliente: meta.enlace || null,
    por_whatsapp: meta.por_whatsapp || null,
    por_correo: meta.por_correo || null,
    entregado: Number(fila.procesado) === 1,
    atendido_en: meta.atendido_en || null,
    creado_en: fila.recibido_en,
  };
}

async function listarAvisos(supabase, { limite = 60, desde = null } = {}) {
  let consulta = supabase
    .from('mensajes_whatsapp')
    .select('id, contenido_mensaje, respuesta_ia, procesado, recibido_en')
    .eq('tipo_mensaje', TIPO_AVISO)
    .order('recibido_en', { ascending: false })
    .limit(limite);
  if (desde) consulta = consulta.gte('recibido_en', desde);

  const { data, error } = await consulta;
  if (error) throw error;
  return (data || []).map(leerFila);
}

/** Marca un aviso como atendido (o lo desmarca). */
async function marcarAtendido(supabase, id, atendido = true) {
  const { data: fila, error } = await supabase
    .from('mensajes_whatsapp')
    .select('id, respuesta_ia')
    .eq('id', id)
    .eq('tipo_mensaje', TIPO_AVISO)
    .single();
  if (error || !fila) return false;

  let meta = {};
  try { meta = JSON.parse(fila.respuesta_ia || '{}') || {}; } catch { meta = {}; }
  meta.atendido_en = atendido ? new Date().toISOString() : null;

  const { error: errorGuardar } = await supabase
    .from('mensajes_whatsapp')
    .update({ respuesta_ia: JSON.stringify(meta) })
    .eq('id', id);
  return !errorGuardar;
}

// ── Enviar ──────────────────────────────────────────────────────────

/** "hoy a las 21:00", "mañana a las 09:30": una hora de Ica para leerla de un vistazo. */
function horaDeIca(iso) {
  const enIca = new Date(new Date(iso).getTime() - 5 * 3600000);
  const fecha = enIca.toISOString().slice(0, 10);
  const hora = enIca.toISOString().slice(11, 16);
  const hoy = fechaHoyEnPeru();
  if (fecha === hoy) return `hoy a las ${hora}`;
  return fecha > hoy ? `mañana a las ${hora}` : `el ${fecha.slice(8, 10)}/${fecha.slice(5, 7)} a las ${hora}`;
}

const LARGO_MAXIMO = 1500; // WhatsApp corta en 1600; el margen es para el recordatorio.

/**
 * Corta un mensaje largo en partes de hasta LARGO_MAXIMO, entre párrafos.
 * Un párrafo que solo ya se pasa se corta entre líneas, y una línea que se
 * pasa, a la fuerza: mejor un corte feo que un mensaje que no llega.
 */
function partirMensaje(texto, maximo = LARGO_MAXIMO) {
  const t = String(texto || '');
  if (t.length <= maximo) return [t];

  const trozos = [];
  for (const parrafo of t.split('\n\n')) {
    if (parrafo.length <= maximo) { trozos.push(parrafo); continue; }
    let actual = '';
    for (const linea of parrafo.split('\n')) {
      const pedazos = [];
      for (let i = 0; i < linea.length; i += maximo) pedazos.push(linea.slice(i, i + maximo));
      for (const pedazo of pedazos.length ? pedazos : ['']) {
        if (actual && (actual.length + 1 + pedazo.length) > maximo) { trozos.push(actual); actual = ''; }
        actual = actual ? `${actual}\n${pedazo}` : pedazo;
      }
    }
    if (actual) trozos.push(actual);
  }

  const partes = [];
  let actual = '';
  for (const trozo of trozos) {
    if (actual && (actual.length + 2 + trozo.length) > maximo) { partes.push(actual); actual = ''; }
    actual = actual ? `${actual}\n\n${trozo}` : trozo;
  }
  if (actual) partes.push(actual);
  return partes;
}

async function mandarPorWhatsApp(supabase, preferencias, { titulo, cuerpo }, ventana) {
  const numero = preferencias.whatsapp;
  if (!numero) return 'sin_numero';

  if (ventana.abierta) {
    // Si la ventana está por cerrarse, el propio aviso se lo dice: es la
    // única forma de avisarle que está a punto de quedarse sin avisos.
    const quedan = (new Date(ventana.cierra_en).getTime() - Date.now()) / 3600000;
    const recordatorio = quedan < HORAS_PARA_RECORDAR && !/Respóndeme/.test(cuerpo)
      ? `\n\n⏳ Solo puedo escribirte hasta ${horaDeIca(ventana.cierra_en)}. Respóndeme con un 👍 y te sigo avisando.`
      : '';

    // WhatsApp rechaza los mensajes de más de 1600 caracteres (código 21617):
    // uno largo se manda en partes, cortadas entre párrafos.
    let ultimo = { ok: true };
    for (const parte of partirMensaje(`*${titulo}*\n\n${cuerpo}${recordatorio}`)) {
      ultimo = await enviarMensajeWhatsApp(numero, parte);
      if (!ultimo.ok) break;
    }
    return ultimo.ok ? 'ok' : `error_${ultimo.codigoError || 'envio'}`;
  }

  // Con una plantilla aprobada por Meta se puede escribir aunque la ventana
  // esté cerrada. Lleva dos variables: el título y el cuerpo.
  const plantilla = (process.env.TWILIO_PLANTILLA_AVISOS || '').trim();
  if (plantilla) {
    const r = await enviarPlantillaWhatsApp(numero, plantilla, {
      1: titulo,
      // Las variables de plantilla no admiten saltos de línea.
      2: String(cuerpo).replace(/\s*\n+\s*/g, ' · ').slice(0, 900),
    });
    return r.ok ? 'ok' : `error_${r.codigoError || 'plantilla'}`;
  }

  return 'ventana_cerrada';
}

async function mandarPorCorreo(config, { titulo, cuerpo, html }, whatsappCerrado) {
  // Si el WhatsApp está cerrado, el correo es lo único que le llega: tiene que
  // decirle por qué, y cómo se reabre. Va con el formato simple para que esa
  // línea quede arriba de todo.
  const conAviso = whatsappCerrado
    ? 'OJO: este aviso NO te llegó por WhatsApp, porque hace más de 24 horas que no le escribes al agente. '
      + `Mándale un "hola" desde tu celular y los avisos vuelven a llegarte ahí.\n\n${cuerpo}`
    : cuerpo;

  const r = await enviarCorreo({
    asunto: titulo,
    html: (!whatsappCerrado && html)
      || construirHtmlAviso({ titulo, cuerpo: conAviso, empresa: config && config.nombre_agencia }),
  }, config);
  return r.enviado ? 'ok' : (r.motivo || 'error');
}

/**
 * Avisa por todos los canales que haya y deja escrito qué pasó en cada uno.
 * Nunca lanza: un aviso que falla no puede tumbar la atención al comprador.
 *
 * @param datos  { titulo, cuerpo, clave?, numeroCliente?, enlace?, html? }
 */
async function avisar(tipo, datos, config, { supabase = obtenerSupabase() } = {}) {
  try {
    const def = TIPOS[tipo];
    if (!def) return { entregado: false, motivo: 'tipo_desconocido' };

    const preferencias = leerPreferencias(config);
    if (def.apagable && preferencias.activos[tipo] === false) return { entregado: false, apagado: true };

    const clave = limpiarClave(datos.clave);
    if (clave && await yaSeAviso(supabase, clave)) return { entregado: false, repetido: true };

    // La ventana se mira una vez y la usan los dos canales: el WhatsApp para
    // saber si puede salir, y el correo para avisar que el WhatsApp no salió.
    const ventana = await ventanaDeWhatsApp(supabase, preferencias.whatsapp);
    const conPlantilla = Boolean((process.env.TWILIO_PLANTILLA_AVISOS || '').trim());
    const whatsappCerrado = Boolean(preferencias.whatsapp) && !ventana.abierta && !conPlantilla;

    const [porWhatsapp, porCorreo] = await Promise.all([
      mandarPorWhatsApp(supabase, preferencias, datos, ventana).catch(() => 'error'),
      mandarPorCorreo(config, datos, whatsappCerrado).catch(() => 'error'),
    ]);

    const entregado = porWhatsapp === 'ok' || porCorreo === 'ok';

    const { error } = await supabase.from('mensajes_whatsapp').insert({
      numero_telefono: CANAL_AVISOS,
      contenido_mensaje: `${datos.titulo}\n\n${datos.cuerpo}`,
      remitente: 'asistente',
      tipo_mensaje: TIPO_AVISO,
      respuesta_ia: JSON.stringify({
        tipo,
        clave: clave || undefined,
        titulo: datos.titulo,
        cuerpo: datos.cuerpo,
        cliente: datos.numeroCliente || undefined,
        enlace: datos.enlace || undefined,
        por_whatsapp: porWhatsapp,
        por_correo: porCorreo,
      }),
      procesado: entregado ? 1 : 0,
    });
    if (error) console.error('[Avisos] No se pudo guardar el aviso:', error.message);

    const como = entregado ? 'entregado' : 'NO ENTREGADO';
    console.log(`[Avisos] ${tipo} ${como} — whatsapp: ${porWhatsapp}, correo: ${porCorreo}`);

    return { entregado, por_whatsapp: porWhatsapp, por_correo: porCorreo };
  } catch (error) {
    console.error('[Avisos] Falló el aviso:', error.message);
    return { entregado: false, motivo: 'error' };
  }
}

// ── Los avisos concretos ────────────────────────────────────────────

/** "HOY a las 19:30", "mañana a las 10:00", "el sábado 5 a las 17:00". */
function cuandoEs(fechaVisita) {
  const texto = String(fechaVisita || '');
  const fecha = texto.slice(0, 10);
  const hora = texto.slice(11, 16);

  const hoy = fechaHoyEnPeru();
  const manana = new Date(new Date(`${hoy}T12:00:00Z`).getTime() + 86400000).toISOString().slice(0, 10);

  if (fecha === hoy) return `HOY a las ${hora}`;
  if (fecha === manana) return `mañana a las ${hora}`;

  const dia = new Date(`${fecha}T12:00:00Z`);
  if (Number.isNaN(dia.getTime())) return formatearFechaCompleta(fechaVisita);
  return `el ${DIAS[dia.getUTCDay()]} ${dia.getUTCDate()} a las ${hora}`;
}

/** Lo que falta para una visita de hoy, en palabras. Vacío si no es hoy. */
function cuantoFalta(fechaVisita) {
  const texto = String(fechaVisita || '');
  if (texto.slice(0, 10) !== fechaHoyEnPeru()) return '';

  const [hh, mm] = texto.slice(11, 16).split(':').map(Number);
  const minutos = hh * 60 + mm - minutosDelDiaEnPeru();
  if (minutos <= 0) return 'Es AHORA.';
  if (minutos < 60) return `Faltan ${minutos} minutos.`;

  const horas = Math.floor(minutos / 60);
  const resto = minutos % 60;
  return `Faltan ${horas} h${resto ? ` ${resto} min` : ''}.`;
}

function avisoDeVisita(visita, origen, config) {
  const { recojo, resto } = separarRecojo(visita.notas);
  const enlace = enlaceWhatsApp(visita.numero_telefono, visita.notas);

  const lineas = [
    `${visita.nombre_cliente} — ${visita.proyecto_interes}`,
    cuantoFalta(visita.fecha_visita),
    recojo ? `MOVILIDAD: recoger en ${recojo}` : '',
    resto || '',
    enlace ? `Escríbele: ${enlace}` : 'Llegó sin número de teléfono: revisa las notas de la visita en el panel.',
    origen === 'link' ? 'La agendó desde el calendario web.' : 'La agendó conversando con el agente.',
  ].filter(Boolean);

  return {
    titulo: `Nueva visita ${cuandoEs(visita.fecha_visita)}`,
    cuerpo: lineas.join('\n'),
    clave: `visita:${visita.id}`,
    numeroCliente: visita.numero_telefono,
    enlace,
    // El correo de visita conserva su tabla, que es más cómoda de leer.
    html: construirHtml({
      nombre: visita.nombre_cliente,
      telefono: visita.numero_telefono,
      proyecto: visita.proyecto_interes,
      fechaLegible: formatearFechaCompleta(visita.fecha_visita),
      notas: visita.notas,
      origen,
      empresa: config && config.nombre_agencia,
    }),
  };
}

function avisarVisitaNueva(visita, origen, config, opciones) {
  return avisar('visita_nueva', avisoDeVisita(visita, origen, config), config, opciones);
}

// ── El resumen ──────────────────────────────────────────────────────

/** El día de Ica [desde, hasta) en horas UTC: Perú es UTC-5 todo el año. */
function rangoDelDia(fecha) {
  const desde = new Date(`${fecha}T05:00:00Z`);
  return { desde: desde.toISOString(), hasta: new Date(desde.getTime() + 86400000).toISOString() };
}

function diaAnterior(fecha, dias = 1) {
  return new Date(new Date(`${fecha}T12:00:00Z`).getTime() - dias * 86400000).toISOString().slice(0, 10);
}

function lineaDeVisita(v) {
  const { recojo } = separarRecojo(v.notas);
  const enlace = enlaceWhatsApp(v.numero_telefono, v.notas);
  return `• ${String(v.fecha_visita).slice(11, 16)} — ${v.nombre_cliente} · ${v.proyecto_interes}`
    + (recojo ? ` · RECOGER EN ${recojo}` : '')
    + (enlace ? `\n  ${enlace}` : '');
}

/**
 * Los clientes que pidieron hablar con ella y siguen esperando.
 *
 * Un pedido deja de estar pendiente cuando lo marca atendido en el panel, o
 * cuando ella misma le contestó a ese cliente desde el panel después.
 */
async function pendientesDeAtender(supabase) {
  const desde = new Date(Date.now() - 5 * 86400000).toISOString();
  const avisos = (await listarAvisos(supabase, { limite: 100, desde }))
    .filter(a => ['cliente_te_necesita', 'cliente_en_el_lugar'].includes(a.tipo) && !a.atendido_en);

  if (avisos.length === 0) return [];

  const numeros = [...new Set(avisos.map(a => a.numero_cliente).filter(Boolean))];
  const contestados = new Map();

  if (numeros.length) {
    const { data } = await supabase
      .from('mensajes_whatsapp')
      .select('numero_telefono, recibido_en')
      .eq('tipo_mensaje', 'manual')
      .in('numero_telefono', numeros)
      .gte('recibido_en', desde);
    for (const m of data || []) {
      const previo = contestados.get(m.numero_telefono);
      if (!previo || m.recibido_en > previo) contestados.set(m.numero_telefono, m.recibido_en);
    }
  }

  // Uno por cliente, el más reciente.
  const vistos = new Set();
  return avisos.filter((a) => {
    const respondido = contestados.get(a.numero_cliente);
    if (respondido && respondido > a.creado_en) return false;
    if (vistos.has(a.numero_cliente)) return false;
    vistos.add(a.numero_cliente);
    return true;
  });
}

function haceCuanto(iso) {
  const horas = Math.floor((Date.now() - new Date(iso).getTime()) / 3600000);
  if (horas < 1) return 'hace un rato';
  if (horas < 24) return `hace ${horas} h`;
  const dias = Math.floor(horas / 24);
  return dias === 1 ? 'ayer' : `hace ${dias} días`;
}

/** Cuántos compradores distintos escribieron en un día de Ica. */
async function cuantosEscribieron(supabase, fecha) {
  const rango = rangoDelDia(fecha);
  const { data } = await supabase.from('mensajes_whatsapp').select('numero_telefono, tipo_mensaje')
    .eq('remitente', 'usuario')
    .gte('recibido_en', rango.desde).lt('recibido_en', rango.hasta)
    .limit(1000);

  return new Set(
    (data || []).filter(m => !TIPOS_INTERNOS.includes(m.tipo_mensaje)).map(m => m.numero_telefono),
  ).size;
}

function escribieronTantos(n) {
  if (n === 0) return 'no escribió nadie';
  return n === 1 ? 'escribió 1 persona' : `escribieron ${n} personas`;
}

function bloquePendientes(pendientes) {
  if (!pendientes.length) return '';
  return `*Te están esperando (${pendientes.length})*\n${pendientes.slice(0, 6).map(a =>
    `• ${a.titulo} (${haceCuanto(a.creado_en)})${a.enlace_cliente ? `\n  ${a.enlace_cliente}` : ''}`).join('\n')}`;
}

// La misma línea cierra los dos mensajes del día. No es cortesía: su respuesta
// es lo único que mantiene abierto el canal.
const PEDIDO_DE_RESPUESTA = 'Respóndeme con cualquier cosa, un 👍 basta, y te sigo avisando por acá: '
  + 'WhatsApp solo me deja escribirte durante 24 horas desde tu último mensaje.';

/**
 * El resumen del día, escrito para leerse en WhatsApp.
 *
 * Hay dos al día, y no por gusto. Con uno solo, la cadena se sostiene de un
 * único mensaje diario de la dueña: si contesta el de las 7:00 enseguida, el
 * siguiente cae en el borde exacto de las 24 horas, y si un día no contesta,
 * se queda sin avisos sin enterarse. Con el de la mañana y el del cierre,
 * contestar cualquiera de los dos deja al siguiente a unas 12 horas, lejos
 * del borde.
 *
 * @param momento  'manana' (lo que viene hoy) o 'cierre' (cómo quedó el día)
 */
async function armarResumen(supabase = obtenerSupabase(), momento = 'manana', { probarSaldo } = {}) {
  const hoy = fechaHoyEnPeru();
  const manana = new Date(new Date(`${hoy}T12:00:00Z`).getTime() + 86400000).toISOString().slice(0, 10);
  const ayer = diaAnterior(hoy);
  const esCierre = momento === 'cierre';

  const [visitas, pendientes, escribieron, sinCerrar, saldo, catalogo] = await Promise.all([
    supabase.from('visitas').select('*')
      .gte('fecha_visita', `${ayer}T00:00:00`).lte('fecha_visita', `${manana}T23:59:59`)
      .neq('estado', 'cancelada').order('fecha_visita'),
    pendientesDeAtender(supabase).catch(() => []),
    cuantosEscribieron(supabase, esCierre ? hoy : ayer).catch(() => 0),
    // Si esta lectura falla, el resumen sale igual, sin el bloque.
    leerSinCerrar(supabase).catch(() => []),
    estadoDelSaldo(supabase, probarSaldo).catch(() => null),
    bloqueCatalogo(supabase, hoy).catch(() => ''),
  ]);

  const todas = visitas.data || [];
  const deHoy = todas.filter(v => String(v.fecha_visita).startsWith(hoy));
  const deManana = todas.filter(v => String(v.fecha_visita).startsWith(manana));

  const minutos = minutosDelDiaEnPeru();
  const saludo = minutos < 12 * 60 ? 'Buenos días' : (minutos < 19 * 60 ? 'Buenas tardes' : 'Buenas noches');
  const diaSemana = DIAS[new Date(`${hoy}T12:00:00Z`).getUTCDay()];
  const numeroDia = Number(hoy.slice(8, 10));

  const partes = [];

  if (esCierre) {
    partes.push(`${saludo}. Así cerró el ${diaSemana} ${numeroDia}:`);
    partes.push(`*Hoy* ${escribieronTantos(escribieron)}.`);

    partes.push(deManana.length
      ? `*Mañana (${deManana.length})*\n${deManana.map(lineaDeVisita).join('\n')}`
      : '*Mañana:* ninguna visita agendada todavía.');
  } else {
    partes.push(`${saludo}. Esto es lo de hoy, ${diaSemana} ${numeroDia}:`);

    partes.push(deHoy.length
      ? `*Visitas de hoy (${deHoy.length})*\n${deHoy.map(lineaDeVisita).join('\n')}`
      : '*Visitas de hoy:* ninguna.');

    if (deManana.length) {
      partes.push(`*Mañana (${deManana.length})*\n${deManana.map(lineaDeVisita).join('\n')}`);
    }

    partes.push(`*Ayer* ${escribieronTantos(escribieron)}.`);
  }

  const esperando = bloquePendientes(pendientes);
  if (esperando) partes.splice(esCierre ? 2 : 1, 0, esperando);

  // Si el agente estuvo sin saldo, es lo primero que tiene que leer.
  if (LINEA_DEL_SALDO[saldo]) partes.splice(1, 0, LINEA_DEL_SALDO[saldo]);

  // Las visitas que ya pasaron y nadie cerró. Antes esto pedía entrar al panel
  // a marcarlas y en tres meses no se marcó ninguna: ahora se cierran
  // contestando este mismo mensaje (ver cierreDeVisitas.js). En la tarde va la
  // lista entera, que es cuando se acuerda de cómo le fue; en la mañana, corta,
  // para no tapar las visitas del día.
  const porCerrar = bloqueSinCerrar(sinCerrar, { maximo: esCierre ? 6 : 3, hoy });
  if (porCerrar) partes.push(porCerrar);

  // Lo que el catálogo dice y ya venció o se contradice. Va al final: es
  // trabajo de escritorio, no algo que tenga que hacer en la próxima hora.
  if (catalogo) partes.push(catalogo);

  partes.push(PEDIDO_DE_RESPUESTA);

  return {
    titulo: esCierre ? `Cierre del ${diaSemana} ${numeroDia}` : `Tu resumen del ${diaSemana} ${numeroDia}`,
    cuerpo: partes.join('\n\n'),
    clave: `${esCierre ? 'cierre' : 'resumen'}:${hoy}`,
    hay: { hoy: deHoy.length, manana: deManana.length, pendientes: pendientes.length, sin_cerrar: sinCerrar.length, saldo, catalogo: Boolean(catalogo) },
  };
}

// Si nada cambió en el catálogo, el mismo pedido no vuelve antes de esto.
const DIAS_ENTRE_RECORDATORIOS = 3;

/**
 * Lo que hay que revisar en el catálogo, o '' si no hay nada o si ya se le
 * dijo hace poco.
 *
 * No va en cada resumen: dos mensajes al día con la misma lista se dejan de
 * leer. Sale cuando cambia lo que hay que revisar (una fecha que pasa a
 * vencida, un precio que se corrige a medias) y, si no cambia, cada tres días.
 */
async function bloqueCatalogo(supabase, hoy) {
  const desde = new Date(Date.now() - DIAS_ENTRE_RECORDATORIOS * 86400000).toISOString();
  const [proyectos, recientes] = await Promise.all([
    supabase.from('proyectos').select('*').eq('activo', true).order('orden'),
    supabase.from('mensajes_whatsapp').select('respuesta_ia')
      .eq('numero_telefono', CANAL_AVISOS).gte('recibido_en', desde)
      .order('id', { ascending: false }).limit(200),
  ]);
  if (proyectos.error) throw proyectos.error;

  const bloque = bloqueDelCatalogo(revisarCatalogo(proyectos.data || [], hoy));
  if (!bloque) return '';

  const yaDicho = (recientes.data || []).some((fila) => {
    const aviso = leerFila(fila);
    return aviso.tipo === 'resumen_diario' && aviso.cuerpo.includes(bloque);
  });
  return yaDicho ? '' : bloque;
}

/** El resumen de la mañana. Lo llama el cron; con la clave no sale dos veces. */
async function avisarResumenDiario(config, opciones = {}) {
  const supabase = opciones.supabase || obtenerSupabase();
  const resumen = await armarResumen(supabase, 'manana');
  return avisar('resumen_diario', resumen, config, { supabase });
}

// ── El saldo de OpenAI ──────────────────────────────────────────────

const SIN_SALDO = /insufficient_quota|credit_balance|no credits|exceeded your current quota/i;

function esFaltaDeSaldo(error) {
  return SIN_SALDO.test(`${error && error.code} ${error && error.type} ${error && error.message}`);
}

const TITULO_SIN_SALDO = 'El agente se quedó sin saldo';

/**
 * ¿El agente tiene saldo? true, false, o null si no se pudo saber (otra
 * falla, que no es motivo para decirle nada a la dueña).
 *
 * Cuesta una respuesta de una palabra, y solo se pregunta cuando hubo un aviso
 * de falta de saldo desde el último resumen.
 */
async function hayaSaldo() {
  // Se pide recién aquí: openai.js requiere este archivo al cargar.
  const { obtenerClienteOpenAI, parametrosDelModelo, MODELO } = require('./openai');
  try {
    await obtenerClienteOpenAI().chat.completions.create({
      model: MODELO,
      messages: [{ role: 'user', content: 'Responde solo: ok' }],
      ...parametrosDelModelo(MODELO),
    });
    return true;
  } catch (error) {
    if (esFaltaDeSaldo(error)) return false;
    console.error('[Avisos] No se pudo comprobar el saldo:', error.message);
    return null;
  }
}

/**
 * Si desde el último resumen el agente avisó que se quedó sin saldo, el
 * resumen siguiente le dice a la dueña si ya volvió a contestar.
 *
 * El 4 de diciembre se recargó la cuenta y no había cómo decírselo: el aviso
 * de la falta le había llegado y el de la vuelta no existía. Sale una sola
 * vez: el resumen que lo lleva ya es posterior a la falta.
 *
 * @returns 'volvio', 'sigue' o null (no hay nada que decir).
 */
async function estadoDelSaldo(supabase, probar = hayaSaldo) {
  const desde = new Date(Date.now() - 3 * 86400000).toISOString();
  const { data, error } = await supabase
    .from('mensajes_whatsapp')
    .select('id, respuesta_ia')
    .eq('numero_telefono', CANAL_AVISOS)
    .eq('tipo_mensaje', TIPO_AVISO)
    .gte('recibido_en', desde)
    .order('id', { ascending: false })
    .limit(300);
  if (error || !data) return null;

  // De la más nueva a la más vieja: lo que aparezca primero manda.
  for (const fila of data) {
    let meta = {};
    try { meta = JSON.parse(fila.respuesta_ia || '{}') || {}; } catch { meta = {}; }
    if (meta.tipo === 'resumen_diario') return null;
    if (meta.tipo === 'agente_sin_respuesta' && meta.titulo === TITULO_SIN_SALDO) {
      const hay = await probar();
      if (hay === true) return 'volvio';
      if (hay === false) return 'sigue';
      return null;
    }
  }
  return null;
}

const LINEA_DEL_SALDO = {
  volvio: '✅ *Ya recargamos el saldo: estamos en marcha nuevamente.* El agente vuelve a contestarles a todos los clientes.',
  sigue: '⚠️ *El agente sigue sin saldo.* Mientras no se recargue, a los clientes que escriben solo les llega un mensaje de disculpa.',
};

/**
 * El agente no pudo contestarle a un cliente.
 *
 * Hasta el 2 de diciembre esta falla era muda: el comprador recibía una
 * disculpa y nadie más se enteraba. Ese día la cuenta de OpenAI se quedó sin
 * saldo, que no es una falla pasajera: mientras no se recargue, el agente no
 * le contesta a NADIE. Por eso el aviso dice cuál de las dos cosas pasó.
 *
 * Sale una vez por cliente y por día: si escribe cinco veces, es un aviso.
 */
async function avisarFallaDelAgente(numeroCliente, error, config, opciones = {}) {
  const sinSaldo = esFaltaDeSaldo(error);
  const enlace = enlaceWhatsApp(numeroCliente);

  const cuerpo = [
    'Un cliente escribió y el agente no pudo contestarle. Solo recibió un mensaje de disculpa.',
    sinSaldo
      ? '*Motivo:* la cuenta de OpenAI se quedó sin saldo. Hasta que se recargue, el agente no le va a contestar a nadie.'
      : '*Motivo:* falló el servicio de inteligencia artificial. Suele ser pasajero.',
    enlace
      ? `Escríbele tú: ${enlace}`
      : 'Llegó sin número de teléfono: búscalo en la zona Mensajes del panel.',
  ].join('\n\n');

  return avisar('agente_sin_respuesta', {
    titulo: sinSaldo ? TITULO_SIN_SALDO : 'El agente no pudo contestar',
    cuerpo,
    numeroCliente,
    enlace,
    clave: `falla:${numeroCliente}:${fechaHoyEnPeru()}`,
  }, config, opciones);
}

/** El cierre de la tarde: cómo quedó el día y lo que viene mañana. */
async function avisarCierreDiario(config, opciones = {}) {
  const supabase = opciones.supabase || obtenerSupabase();
  const cierre = await armarResumen(supabase, 'cierre');
  return avisar('resumen_diario', cierre, config, { supabase });
}

/**
 * Lo que el agente le contesta a la dueña cuando ELLA le escribe.
 *
 * Su mensaje hace dos cosas: abre la ventana de 24 horas para que los avisos
 * le lleguen en el momento, y le trae el resumen. Si acaba de recibirlo —o
 * sea, está contestando el de la mañana con un 👍— no se le repite entero:
 * se le confirma hasta cuándo quedó abierto el canal.
 *
 * Y si lo que escribe es cómo terminó una visita ("10 fue", "no vino"), eso
 * se anota y se le confirma: es la respuesta que el propio resumen le pide.
 *
 * @param texto  Lo que escribió. Sin texto se comporta como antes.
 */
async function respuestaParaLaDuena(supabase = obtenerSupabase(), texto = '') {
  const cierre = await atenderCierre(supabase, texto).catch((err) => {
    // Un fallo acá no puede dejarla sin respuesta: sigue al resumen.
    console.error('[Avisos] No se pudo atender el cierre de visitas:', err.message);
    return null;
  });
  if (cierre) return cierre;

  const haceTresHoras = new Date(Date.now() - 3 * 3600000).toISOString();
  const recientes = await listarAvisos(supabase, { limite: 10, desde: haceTresHoras }).catch(() => []);
  const yaLoTiene = recientes.some(a => a.tipo === 'resumen_diario' && a.por_whatsapp === 'ok');

  if (yaLoTiene) {
    // Su mensaje acaba de entrar, así que la ventana se cierra en 24 horas.
    const hasta = horaDeIca(new Date(Date.now() + MINUTOS_DE_VENTANA * 60 * 1000).toISOString());
    return `Listo ✅ Te aviso por acá apenas alguien agende una visita o pida hablar contigo. `
      + `El canal queda abierto hasta ${hasta}; cada vez que me escribes se renueva por 24 horas.`;
  }

  const resumen = await armarResumen(supabase, minutosDelDiaEnPeru() >= 15 * 60 ? 'cierre' : 'manana');

  // Queda anotado como entregado: es la respuesta directa a su mensaje, y es
  // lo que evita repetírselo entero si enseguida contesta "ok".
  const { error } = await supabase.from('mensajes_whatsapp').insert({
    numero_telefono: CANAL_AVISOS,
    contenido_mensaje: `${resumen.titulo}\n\n${resumen.cuerpo}`,
    remitente: 'asistente',
    tipo_mensaje: TIPO_AVISO,
    respuesta_ia: JSON.stringify({
      tipo: 'resumen_diario',
      // Con la misma clave que usa el cron: si lo pidió ella hace un rato, el
      // automático de ese momento del día no se lo repite.
      clave: resumen.clave,
      titulo: resumen.titulo,
      cuerpo: resumen.cuerpo,
      por_whatsapp: 'ok',
      por_correo: null,
    }),
    procesado: 1,
  });
  if (error) console.error('[Avisos] No se pudo anotar el resumen pedido:', error.message);

  return resumen.cuerpo;
}

/**
 * El resultado de un canal, dicho para alguien que no programa.
 *
 * El código interno ('ventana_cerrada', 'solo_entrega_a:...') sirve para
 * depurar; a la dueña hay que decirle qué pasó y qué tiene que hacer.
 */
function explicarResultado(canal, codigo) {
  const c = String(codigo || '');

  if (canal === 'whatsapp') {
    if (c === 'ok') return { bien: true, texto: 'Llegó por WhatsApp.' };
    if (c === 'sin_numero') return { bien: false, texto: 'No hay un WhatsApp configurado para avisarte.' };
    if (c === 'ventana_cerrada') {
      return {
        bien: false,
        texto: 'No se pudo mandar por WhatsApp: hace más de 24 horas que no le escribes al agente, y WhatsApp '
          + 'no lo deja escribirte primero. Mándale un "hola" desde tu celular y los avisos vuelven a llegar.',
      };
    }
    return { bien: false, texto: `WhatsApp rechazó el envío (${c.replace(/^error_/, 'código ')}).` };
  }

  if (c === 'ok') return { bien: true, texto: 'Llegó por correo.' };
  if (c === 'sin_destinatarios') return { bien: false, texto: 'No hay un correo configurado para avisarte.' };
  if (c === 'sin_api_key') return { bien: false, texto: 'El envío de correos no está configurado en el servidor.' };
  if (c.startsWith('solo_entrega_a:')) {
    return {
      bien: false,
      texto: `El correo NO está llegando. La cuenta que envía los correos es de prueba y solo puede entregarle a `
        + `${c.slice('solo_entrega_a:'.length)}. Para que te lleguen a ti hay que verificar un dominio en Resend, `
        + 'o abrir la cuenta de Resend con tu propio correo.',
    };
  }
  return { bien: false, texto: `El correo falló (${c || 'sin detalle'}).` };
}

/** Cómo está cada canal ahora mismo, para mostrarlo en el panel. */
async function estadoDeCanales(supabase, config) {
  const preferencias = leerPreferencias(config);
  const ventana = await ventanaDeWhatsApp(supabase, preferencias.whatsapp);

  const recientes = await listarAvisos(supabase, { limite: 15 }).catch(() => []);
  const ultimoCorreo = recientes.find(a => a.por_correo && a.por_correo !== 'sin_destinatarios');

  return {
    whatsapp: {
      numero: preferencias.whatsapp,
      ventana_abierta: ventana.abierta,
      cierra_en: ventana.cierra_en,
      con_plantilla: Boolean((process.env.TWILIO_PLANTILLA_AVISOS || '').trim()),
    },
    correo: {
      destino: (config && config.email_alertas) || '',
      ultimo_resultado: ultimoCorreo ? ultimoCorreo.por_correo : null,
    },
  };
}

module.exports = {
  CANAL_AVISOS,
  TIPO_AVISO,
  TIPO_DUENA,
  TIPOS_INTERNOS,
  TIPOS,
  normalizarNumero,
  enlaceWhatsApp,
  leerPreferencias,
  serializarPreferencias,
  esLaDuena,
  ventanaDeWhatsApp,
  avisar,
  avisarVisitaNueva,
  avisoDeVisita,
  avisarResumenDiario,
  avisarCierreDiario,
  avisarFallaDelAgente,
  esFaltaDeSaldo,
  estadoDelSaldo,
  armarResumen,
  bloqueCatalogo,
  partirMensaje,
  respuestaParaLaDuena,
  listarAvisos,
  marcarAtendido,
  pendientesDeAtender,
  estadoDeCanales,
  explicarResultado,
  cuandoEs,
  cuantoFalta,
  limpiarClave,
};
