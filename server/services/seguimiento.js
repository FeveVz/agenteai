/**
 * El seguimiento de las conversaciones que quedaron inconclusas.
 *
 * Medido el 2 de diciembre: 246 conversaciones sin visita agendada, y a
 * ninguna se le volvió a escribir nunca. El 45% de los contactos escribe una
 * vez y desaparece, y hasta hoy lo único que había era una lista en el panel
 * para que la dueña les escribiera a mano.
 *
 * La regla que ordena todo esto no es nuestra, es de WhatsApp: el agente
 * puede escribirle a un cliente durante las 24 horas siguientes al último
 * mensaje DEL CLIENTE. Pasado ese plazo solo sale una plantilla aprobada por
 * Meta. Por eso hay dos caminos:
 *
 *   1. Dentro de las 24 horas — funciona siempre. Si la conversación lleva un
 *      rato en silencio, el agente la retoma con un mensaje escrito para ESA
 *      conversación. Uno solo: insistir es lo que hace que bloqueen el número.
 *
 *   2. Fuera de las 24 horas — solo si existe TWILIO_PLANTILLA_SEGUIMIENTO.
 *      Sale la plantilla, una vez por cliente, y si contesta se abre la
 *      ventana y el agente sigue como siempre.
 *
 * APAGADO desde el 2 de diciembre de 2026, por decisión del dueño: nada lo
 * llama y, aunque algo lo llamara, no manda (ver SEGUIMIENTO_ENCENDIDO). Lo
 * reemplaza el reporte en Excel de scripts/reporte-contactos.mjs, con el que
 * la dueña les escribe ella misma. Ese reporte usa de acá lo que decide en
 * qué quedó cada conversación (evaluarConversacion, situacionDe,
 * proyectoReciente), y por eso este archivo sigue en pie.
 *
 * Para volver a encenderlo hacen falta las tres cosas: el interruptor de
 * abajo, la ruta /api/cron/seguimiento y sus corridas en vercel.json (las
 * dos últimas están en el commit eb75f49).
 *
 * Cómo está repartido el trabajo, que es la lección de todo este proyecto: el
 * modelo lee bien los DATOS y obedece mal las reglas en prosa. Así que el
 * código decide a quién se le escribe, en qué situación quedó, qué datos
 * todavía no se le dieron y qué horarios existen; el modelo solo redacta. Y
 * lo que redacta se revisa antes de salir.
 */

const { obtenerSupabase } = require('../db');
const { obtenerClienteOpenAI, parametrosDelModelo, describirDiaRelativo, MODELO } = require('./openai');
const { enviarMensajeWhatsApp, enviarPlantillaWhatsApp } = require('./twilio');
const { TIPOS_INTERNOS } = require('./avisos');
const { limpiarWhatsApp } = require('../utils/formatoWhatsApp');
const { horariosOfrecibles, resolverHorario } = require('../utils/fechas');
const { proyectoDeInteres, palabrasPropias, esAlcanzable } = require('../routes/embudo');
const {
  seVaAPensar, aceptoVisita, mandoEnlace, pideUnaPersona, esPropietario, buscaFueraDelCatalogo,
} = require('../utils/conversacion');
const { tieneVoseo } = require('../utils/voseo');

const TIPO_SEGUIMIENTO = 'seguimiento';

// El interruptor. Está en el código y no en una preferencia del panel a
// propósito: mientras diga false, nada de lo que se guarde en la base puede
// hacer que el agente le escriba solo a un cliente.
const SEGUIMIENTO_ENCENDIDO = false;

// Media hora de aire: un mensaje que sale a las 23 h 59 min puede llegar tarde.
const HORAS_DE_VENTANA = 23.5;

// Menos que esto no es una conversación colgada, es alguien que fue a
// almorzar. Retomar a los veinte minutos se lee como apuro.
const HORAS_DE_SILENCIO = 2;

// "Lo converso con mi esposo" necesita que el esposo llegue a la casa.
// Preguntar a las dos horas cómo le fue es no haber escuchado. No puede ser
// más de 6: con corridas a las 10, 14 y 18 h, un silencio más largo dejaría
// a algunos sin ninguna corrida dentro de sus 24 horas.
const HORAS_SI_LO_IBA_A_PENSAR = 5;

// Por cliente, contando los siete días anteriores. El segundo existe para
// quien volvió a conversar y se volvió a quedar callado; un tercero ya es
// perseguirlo.
const MAXIMO_POR_SEMANA = 2;

// Tope de una corrida. La función de Vercel tiene 60 segundos y cada mensaje
// se lleva unos 3; lo que no entre sale en la corrida siguiente.
const MAXIMO_POR_CORRIDA = 12;
const PRESUPUESTO_MS = 40000;

// La plantilla es más delicada: le llega a gente que hace días no escribe, y
// si muchos la reportan, WhatsApp le baja la calidad al número.
const MAXIMO_DE_PLANTILLAS_POR_CORRIDA = 15;
const DIAS_MAXIMOS_PARA_PLANTILLA = 21;

// Si ya fue a ver el proyecto hace poco, lo que sigue es de la asesora.
const DIAS_DESPUES_DE_UNA_VISITA = 14;

/**
 * El texto de la plantilla, tal como hay que presentarlo a Meta.
 *
 * Vive acá para que lo que se guarda en la conversación sea lo mismo que le
 * llegó al cliente. Variables: 1 el nombre del agente, 2 la empresa, 3 el
 * proyecto del que hablaron.
 */
const TEXTO_DE_LA_PLANTILLA = 'Hola, te escribe {{1}} de {{2}} 👋 Hace unos días conversamos sobre {{3}}. '
  + '¿Sigues viendo la opción? Si quieres, te cuento las novedades o coordinamos una visita.';

// Lo que no deja lugar a dudas. Lo demás —un "gracias", un "ya veo"— lo
// decide el modelo leyendo la conversación entera.
const RECHAZO = /\b(no (me )?interesa|ya no (quiero|me interesa|estoy interesad)|ya compre|ya adquiri|no (me )?(escriban|escribas|molesten|molestes)|dejen? de (escribir|molestar)|numero equivocado|se equivoco de numero)\b/;

// Un día o una hora en boca del cliente: estaba hablando de cuándo ir.
const DIA_U_HORA = /\b(hoy|manana|lunes|martes|miercoles|jueves|viernes|sabado|domingo|fin de semana)\b|\b\d{1,2}\s*(:\d{2}|am|pm|de la (manana|tarde))|\ba las? (\d{1,2}|una)\b/;

function sinTildes(texto) {
  return String(texto || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

/**
 * En qué quedó la conversación. De esto depende qué se le escribe.
 *
 *   eligiendo_horario  estaba viendo cuándo ir y no cerró ningún horario
 *   lo_iba_a_pensar    dijo que lo pensaba o que lo conversaba con alguien
 *   solo_la_ficha      escribió una vez, recibió la información y calló
 *   pregunto_y_callo   preguntó, se le contestó y calló
 */
function situacionDe(mensajes) {
  const delCliente = mensajes.filter(m => m.remitente === 'usuario').map(m => String(m.contenido_mensaje || ''));
  const delAgente = mensajes.filter(m => m.remitente !== 'usuario').map(m => String(m.contenido_mensaje || ''));

  const ultimo = delCliente[delCliente.length - 1] || '';
  const anterior = delCliente[delCliente.length - 2] || '';

  // Lo último que dijo manda: "mañana a las 10" y después "mejor lo converso
  // con mi esposa" es alguien que se fue a pensar, no alguien eligiendo hora.
  if (seVaAPensar(ultimo)) return 'lo_iba_a_pensar';

  const elAgenteOfrecioHoras = delAgente.slice(-2).some(t => /\b\d{1,2}:\d{2}\b/.test(t) || mandoEnlace(t));
  const hablabaDeIr = [ultimo, anterior].some(t => t && (aceptoVisita(t) || DIA_U_HORA.test(sinTildes(t))));
  if (elAgenteOfrecioHoras && hablabaDeIr) return 'eligiendo_horario';

  if (anterior && seVaAPensar(anterior)) return 'lo_iba_a_pensar';
  if (delCliente.length <= 1) return 'solo_la_ficha';
  return 'pregunto_y_callo';
}

/**
 * ¿A esta conversación le toca un seguimiento ahora?
 *
 * Es una función pura a propósito: todo lo que decide a quién se le escribe
 * está acá y se puede probar sin base y sin gastar una llamada al modelo.
 *
 * @param mensajes  Los de UN cliente, del más viejo al más nuevo.
 * @param contexto  { ahora, tieneVisita, laTieneLaAsesora, nombres }
 * @returns {{ camino: 'mensaje'|'plantilla'|null, motivo: string, situacion?: string }}
 */
function evaluarConversacion(mensajes, contexto = {}) {
  const ahora = contexto.ahora || Date.now();
  const lista = (mensajes || []).filter(m => !TIPOS_INTERNOS.includes(m.tipo_mensaje));

  const delCliente = lista.filter(m => m.remitente === 'usuario');
  if (delCliente.length === 0) return { camino: null, motivo: 'nunca_escribio' };

  // Con visita agendada (o recién hecha) no hay nada que retomar desde acá.
  if (contexto.tieneVisita) return { camino: null, motivo: 'tiene_visita' };

  // Si pidió hablar con la asesora, la que tiene que escribirle es ella. Un
  // mensaje del agente en el medio le hace creer que nadie leyó su pedido.
  if (contexto.laTieneLaAsesora) return { camino: null, motivo: 'lo_tiene_la_asesora' };

  const ultimoDelCliente = delCliente[delCliente.length - 1];
  const cuandoEscribio = new Date(ultimoDelCliente.recibido_en).getTime();
  const horasDesdeCliente = (ahora - cuandoEscribio) / 3600000;

  // Lo que pasó DESPUÉS de su último mensaje.
  // Por posición y no por hora: la respuesta del agente puede quedar guardada
  // en el mismo instante que el mensaje que contesta.
  const despues = lista.slice(lista.lastIndexOf(ultimoDelCliente) + 1);

  // La dueña le contestó a mano: la conversación es de ella.
  if (despues.some(m => m.tipo_mensaje === 'manual')) return { camino: null, motivo: 'la_lleva_la_asesora' };

  // El agente falló y no le contestó: eso no es una venta colgada, es una
  // pregunta sin respuesta. Ya le salió el aviso a la dueña.
  if (despues.some(m => String(m.contenido_mensaje || '').startsWith('[Error'))) {
    return { camino: null, motivo: 'quedo_sin_respuesta' };
  }

  // Un seguimiento por silencio. Si no contestó al primero, el segundo no lo
  // va a convencer: lo va a molestar.
  if (despues.some(m => m.tipo_mensaje === TIPO_SEGUIMIENTO)) return { camino: null, motivo: 'ya_se_le_hizo' };

  const haceUnaSemana = ahora - 7 * 86400000;
  const recientes = lista.filter(m => m.tipo_mensaje === TIPO_SEGUIMIENTO
    && new Date(m.recibido_en).getTime() > haceUnaSemana).length;
  if (recientes >= MAXIMO_POR_SEMANA) return { camino: null, motivo: 'tope_de_la_semana' };

  const ultimosTres = delCliente.slice(-3).map(m => String(m.contenido_mensaje || ''));

  // Dijo que no. Se respeta, aunque después haya escrito otra cosa corta.
  if (ultimosTres.some(t => RECHAZO.test(sinTildes(t)))) return { camino: null, motivo: 'dijo_que_no' };

  // Quiere una persona: ya salió el aviso, y lo que espera es a la asesora.
  if (ultimosTres.some(t => pideUnaPersona(t, contexto.nombres || []))) {
    return { camino: null, motivo: 'pidio_una_persona' };
  }

  // Un propietario con sus cuotas o alguien que busca alquilar no es una
  // venta que se quedó colgada.
  if (ultimosTres.some(t => esPropietario(t) || buscaFueraDelCatalogo(t))) {
    return { camino: null, motivo: 'no_es_comprador' };
  }

  const situacion = situacionDe(lista);

  const ultimo = lista[lista.length - 1];
  const horasDeSilencio = (ahora - new Date(ultimo.recibido_en).getTime()) / 3600000;
  const espera = situacion === 'lo_iba_a_pensar' ? HORAS_SI_LO_IBA_A_PENSAR : HORAS_DE_SILENCIO;
  if (horasDeSilencio < espera) return { camino: null, motivo: 'todavia_es_pronto', situacion };

  if (horasDesdeCliente < HORAS_DE_VENTANA) return { camino: 'mensaje', motivo: 'en_ventana', situacion };

  if (horasDesdeCliente <= DIAS_MAXIMOS_PARA_PLANTILLA * 24) {
    return { camino: 'plantilla', motivo: 'fuera_de_ventana', situacion };
  }

  return { camino: null, motivo: 'demasiado_viejo' };
}

// ── De qué proyecto hablaron ────────────────────────────────────────

/**
 * El proyecto del que se estaba hablando AL FINAL, que no siempre es el
 * primero por el que preguntó.
 *
 * El contacto ···5019 entró por Torres de Parcona y terminó preguntando por
 * las casas de Pecano Real. Con el proyecto del primer mensaje, el
 * seguimiento le habría hablado del que ya había dejado atrás.
 */
function proyectoReciente(mensajes, nombresDeProyectos) {
  const claves = palabrasPropias(nombresDeProyectos || []);

  for (let i = mensajes.length - 1; i >= 0; i--) {
    const texto = sinTildes(mensajes[i].contenido_mensaje);
    const puntajes = claves
      .map(({ nombre, claves: propias }) => ({
        nombre,
        veces: propias.reduce((suma, c) => suma + (texto.split(c).length - 1), 0),
      }))
      .filter(p => p.veces > 0)
      .sort((a, b) => b.veces - a.veces);

    // Un mensaje que nombra varios por igual (la lista de proyectos) no dice
    // cuál le interesa: se sigue mirando hacia atrás.
    if (puntajes.length === 1 || (puntajes.length > 1 && puntajes[0].veces > puntajes[1].veces)) {
      return puntajes[0].nombre;
    }
  }

  return proyectoDeInteres(mensajes, nombresDeProyectos || []);
}

// ── Qué datos todavía no se le dieron ───────────────────────────────

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto',
  'septiembre', 'octubre', 'noviembre', 'diciembre'];

/**
 * ¿El texto promete algo para un mes que ya pasó?
 *
 * "Títulos previstos para noviembre de 2026", dicho en diciembre, es un dato
 * que juega en contra. No se usa para retomar a nadie.
 */
function yaVencio(texto, ahora = Date.now()) {
  const lima = new Date(ahora - 5 * 3600000);
  const actual = lima.getUTCFullYear() * 12 + lima.getUTCMonth();
  const re = /\b(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)\s+(?:de\s+|del\s+)?(20\d\d)\b/g;

  let m;
  const t = sinTildes(texto);
  while ((m = re.exec(t))) {
    const mes = MESES.indexOf(m[1] === 'setiembre' ? 'septiembre' : m[1]);
    if (Number(m[2]) * 12 + mes < actual) return true;
  }
  return false;
}

// Palabras que están en cualquier frase de cualquier proyecto: no distinguen
// un dato de otro.
const VACIAS = new Set(['para', 'desde', 'hasta', 'como', 'esta', 'este', 'estan', 'tiene', 'tienen', 'cuenta',
  'sobre', 'entre', 'cada', 'solo', 'pero', 'unos', 'unas', 'lote', 'lotes', 'proyecto', 'condominio',
  'urbanizacion', 'minutos', 'cerca', 'ellas', 'ellos', 'fueron', 'titulo', 'entrega', 'area']);

/** Los números y las palabras que identifican una frase. */
function fichas(texto) {
  const t = sinTildes(texto);
  const numeros = (t.match(/\d[\d.,]*\d|\d{2,}/g) || []).map(n => n.replace(/[.,]+$/, ''));
  const palabras = (t.match(/[a-z]{4,}/g) || []).filter(p => !VACIAS.has(p)).map(p => p.slice(0, 6));
  return { numeros, palabras };
}

/** ¿El agente ya le dijo esto? Ante la duda, sí: perder un dato cuesta menos que repetirlo. */
function yaSeDijo(hecho, dicho) {
  const { numeros, palabras } = fichas(hecho);

  if (numeros.length && numeros.filter(n => dicho.numeros.has(n)).length / numeros.length >= 0.5) return true;
  if (!palabras.length) return numeros.length === 0;

  return palabras.filter(p => dicho.palabras.has(p)).length / palabras.length >= 0.6;
}

/**
 * Los datos del proyecto que todavía NO aparecieron en la conversación.
 *
 * La primera versión le pasaba al modelo el proyecto entero y la regla "no
 * repitas lo que ya le diste". Simulado sobre doce conversaciones reales, en
 * nueve repitió lo mismo —"agua, luz y desagüe instalados"— incluso a quien
 * se lo acababa de leer. Ahora la lista ya viene filtrada.
 *
 * Los precios y las cuotas quedan fuera a propósito: es donde un número mal
 * puesto cuesta una venta, y un seguimiento no es el lugar para renegociar.
 */
function hechosSinDecir(proyecto, mensajes, ahora = Date.now()) {
  if (!proyecto) return [];

  const candidatos = [];
  const agregar = (etiqueta, texto, { partir = false } = {}) => {
    const entero = String(texto || '').trim();
    if (!entero) return;
    const trozos = (partir || entero.length > 240)
      ? entero.split(/\n+|(?<=[.!])\s+(?=[A-ZÁÉÍÓÚÑ¡¿])/)
      : [entero];
    for (const trozo of trozos) {
      const limpio = trozo.replace(/\s+/g, ' ').replace(/^[!¡\s]+|[!\s]+$/g, '').trim();
      if (limpio.length < 8 || limpio.length > 240) continue;
      candidatos.push(etiqueta ? `${etiqueta}: ${limpio}` : limpio);
    }
  };

  agregar('Título', proyecto.entrega_titulo);
  agregar('Entrega', proyecto.estado_comercial);
  agregar('', proyecto.caracteristicas, { partir: true });
  agregar('Área de los lotes', proyecto.area_desde);
  agregar('', proyecto.descripcion, { partir: true });

  const delAgente = fichas(
    mensajes.filter(m => m.remitente !== 'usuario').map(m => m.contenido_mensaje || '').join(' '),
  );
  const dicho = { numeros: new Set(delAgente.numeros), palabras: new Set(delAgente.palabras) };

  return candidatos
    // El número de partida no le dice nada a quien todavía no fue a verlo.
    .map(h => h.replace(/\s*Partida registral N°\s*\d+\.?/i, '').trim())
    .filter(h => h.length >= 8)
    .filter(h => !/s\/\s*\d/i.test(h))
    .filter(h => !yaVencio(h, ahora))
    .filter(h => !yaSeDijo(h, dicho))
    .slice(0, 6);
}

// ── Qué horarios existen de verdad ──────────────────────────────────

function aMinutos(hora) {
  const [h, m] = String(hora).split(':').map(Number);
  return h * 60 + m;
}

/**
 * Dos horarios libres, dichos como los diría una persona.
 *
 * No son "los dos primeros": la primera versión ofrecía "hoy a las 11:30 o a
 * las 12:00" a alguien que llevaba horas sin contestar. Nadie se organiza
 * para ir en una hora. Se ofrece uno a la mañana y uno a la tarde, y para hoy
 * solo si faltan al menos tres horas.
 */
async function proximosHorarios(supabase, config, ahora = Date.now()) {
  const horario = resolverHorario(config);
  const hoyLima = new Date(ahora - 5 * 3600000);
  const hoy = hoyLima.toISOString().slice(0, 10);
  const minutosAhora = hoyLima.getUTCHours() * 60 + hoyLima.getUTCMinutes();
  const opciones = [];

  for (let d = 0; d < 7 && opciones.length < 2; d++) {
    const fecha = new Date(hoyLima.getTime() + d * 86400000).toISOString().slice(0, 10);

    const { data: visitas } = await supabase.from('visitas').select('*')
      .gte('fecha_visita', `${fecha}T00:00:00`).lte('fecha_visita', `${fecha}T23:59:59`)
      .neq('estado', 'cancelada');

    let libres = horariosOfrecibles(fecha, visitas || [], horario);
    if (fecha === hoy) libres = libres.filter(h => aMinutos(h) >= minutosAhora + 180);
    if (!libres.length) continue;

    const deManana = libres.find(h => aMinutos(h) < 13 * 60);
    const deTarde = libres.find(h => aMinutos(h) >= 15 * 60) || libres.find(h => aMinutos(h) >= 13 * 60);

    for (const hora of [deManana, deTarde]) {
      if (hora && opciones.length < 2) opciones.push(`${describirDiaRelativo(fecha, hoyLima)} a las ${hora}`);
    }
  }

  return opciones;
}

// ── Lo que se le pide al modelo ─────────────────────────────────────

const ESQUEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['seguir', 'motivo', 'mensaje'],
  properties: {
    seguir: { type: 'boolean', description: 'false solo en los casos que indican las instrucciones.' },
    motivo: { type: 'string', description: 'En una frase, por qué sí o por qué no.' },
    mensaje: { type: 'string', description: 'El mensaje para el cliente. Vacío si seguir es false.' },
  },
};

function instrucciones(nombreAgente, empresa) {
  return `Eres ${nombreAgente || 'la asesora'} de ${empresa}, una inmobiliaria de Ica, Perú, y vendes por WhatsApp. `
    + `Una conversación quedó en silencio hace unas horas y la vas a retomar con UN solo mensaje.

Recibes un JSON con:
- "conversacion": lo que se habló, del más viejo al más nuevo.
- "encargo": qué tiene que lograr tu mensaje en ESTA conversación. Cúmplelo tal cual.
- "datos_que_todavia_no_le_diste": hechos del proyecto que aún no le contaste. Son los únicos datos del proyecto que puedes agregar. Si la lista está vacía, no agregues ninguno.
- "horarios_para_ofrecer": los únicos días y horas que puedes nombrar, escritos como hay que decirlos. Si no viene, no nombres ningún día ni ninguna hora.

Primero decide si corresponde escribirle. Pon seguir = false SOLO si:
- dijo que no le interesa, que ya compró, o pidió que no le escriban;
- no es un comprador: quiere alquilar, vender lo suyo, ofrece un servicio o busca trabajo;
- se equivocó de número, o la conversación no trata de comprar una propiedad.
En cualquier otro caso seguir = true. Un "gracias" o un "ok" no es un no.

Cómo se escribe el mensaje:
- Empieza con "Hola" y, si en la conversación aparece su nombre, su nombre. Sin "¿cómo estás?", sin "espero que estés bien", sin presentarte de nuevo.
- Entre 15 y 40 palabras. Una sola pregunta, y es lo último del mensaje.
- Tiene que notarse que leíste SU conversación: parte de lo que preguntó o de lo que dijo que iba a hacer.
- Prohibido: "quería saber si", "sigues interesado", "te escribo para hacer seguimiento", "no recibí respuesta", "disculpa la molestia" y cualquier reproche por no haber contestado.
- No repitas nada que ya esté en la conversación: ni precios, ni cuotas, ni la ubicación, ni la pregunta con la que cerraste tu último mensaje.
- No nombres montos en soles.
- Español peruano con tuteo. Nunca voseo.
- Texto plano de WhatsApp. Negrita solo para el nombre del proyecto, con UN asterisco a cada lado. A lo más un emoji.
- No digas que eres un asistente ni que el mensaje es automático.`;
}

/** El encargo de cada situación. Es lo que hace que no salgan todos iguales. */
function encargoPara(situacion, { hayDatos, hayHorarios, hayProyecto }) {
  const dato = hayDatos
    ? 'Cuéntale UN dato de "datos_que_todavia_no_le_diste" —el que más le sirva a ella por lo que dijo—'
    : 'No tienes datos nuevos para darle, así que no inventes ninguno';
  const invitar = 'cierra preguntándole si le gustaría ir a conocerlo en persona estos días. Que se pueda contestar con un sí.';
  const sinProyecto = hayProyecto ? '' : ' No se sabe de qué proyecto habló: no nombres ninguno.';

  if (situacion === 'eligiendo_horario') {
    return (hayHorarios
      ? 'Estaba viendo cuándo ir a visitar y no quedó en ningún horario. Ofrécele los dos de "horarios_para_ofrecer", '
        + 'copiados tal como están, y pregúntale cuál le separas. No agregues datos del proyecto.'
      : 'Estaba viendo cuándo ir a visitar y no quedó en ningún horario. Pregúntale qué día y a qué hora le queda '
        + 'mejor para separárselo. No nombres horarios tú.') + sinProyecto;
  }

  if (situacion === 'lo_iba_a_pensar') {
    return 'Dijo que lo iba a pensar o a conversar con alguien. Pregúntale cómo le fue con eso, con sus palabras: si '
      + 'nombró a su esposo, a su esposa o a su familia, nómbralos tú también. '
      + (hayDatos ? 'Si en "datos_que_todavia_no_le_diste" hay uno que ayude a decidir, agrégalo en una frase. ' : '')
      + 'Y cierra preguntándole si les gustaría ir a conocerlo en persona juntos. Sin nombrar horarios.' + sinProyecto;
  }

  if (situacion === 'solo_la_ficha') {
    return 'Pidió información, la recibió y no escribió más. No contestó la pregunta con la que cerraste, así que no '
      + `la repitas. ${dato} y ${invitar}${sinProyecto}`;
  }

  return 'Hizo preguntas, se las contestaste y se quedó en silencio. Retoma desde lo último que le importó a ella. '
    + `${dato} y ${invitar}${sinProyecto}`;
}

// ── Lo que se revisa antes de que salga ─────────────────────────────

/**
 * Arregla los acentos que el modelo a veces rompe al escribir JSON.
 *
 * Visto en la simulación: "confirm\u0000f3" en vez de "confirmó" y
 * "Urbanizaci\u000f3n" en vez de "Urbanización". Es el escape ó con un
 * cero de más o de menos. Como el patrón es mecánico, se puede deshacer.
 */
function repararEscapes(texto) {
  return String(texto || '')
    .replace(/\u0000([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/([\u0001-\u000f])([0-9a-fA-F])/g, (_, c, hex) => String.fromCharCode(c.charCodeAt(0) * 16 + parseInt(hex, 16)));
}

const FRASES_PROHIBIDAS = /(sigues? interesad|hacer(te)? (un )?seguimiento|no (he |hemos )?recib\w* (tu |su )?respuesta|queria saber si|disculpa la molestia|espero que estes bien|como estas\?|mensaje automatico|asistente virtual|inteligencia artificial)/;

/**
 * ¿Este mensaje puede salir? Devuelve por qué no, o null si está bien.
 *
 * Todo lo que se revisa acá ya pasó alguna vez: horarios que no existían,
 * mensajes cortados a la mitad, caracteres rotos.
 */
function revisarMensaje(mensaje, { horarios = [], conversacion = '' } = {}) {
  const texto = String(mensaje || '');

  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(texto)) return 'salió con caracteres rotos';

  const palabras = texto.split(/\s+/).filter(Boolean).length;
  if (palabras < 8) return `quedó demasiado corto (${palabras} palabras)`;
  if (palabras > 60) return `quedó demasiado largo (${palabras} palabras)`;

  if (!/^(hola|buen)/i.test(texto.trim())) return 'no empieza saludando: parece la continuación de otro mensaje';
  if (!texto.includes('?')) return 'no termina en una pregunta';

  if (FRASES_PROHIBIDAS.test(sinTildes(texto))) return 'usa una frase de recordatorio automático';
  if (tieneVoseo(texto)) return 'usa voseo';

  // Un horario que no está en la lista es un horario inventado.
  const permitidos = horarios.join(' ');
  for (const hora of texto.match(/\b\d{1,2}:\d{2}\b/g) || []) {
    if (!permitidos.includes(hora)) return `nombra un horario que no se le dio (${hora})`;
  }

  // Lo mismo con los días: "este viernes" lo dice el modelo sin saber si
  // hoy es sábado.
  const dias = sinTildes(permitidos);
  for (const dia of sinTildes(texto).match(/\b(lunes|martes|miercoles|jueves|viernes|sabado|domingo)\b/g) || []) {
    if (!dias.includes(dia)) return `nombra un día que no se le dio (${dia})`;
  }

  // Y un monto que no salió de la conversación, también.
  const dichos = sinTildes(conversacion);
  for (const monto of sinTildes(texto).match(/s\/\s*[\d.,]*\d/g) || []) {
    const numero = monto.replace(/s\/\s*/, '');
    if (!dichos.includes(numero)) return `nombra un monto que no estaba en la conversación (S/${numero})`;
  }

  return null;
}

/**
 * Le pide al modelo que decida y que escriba, y revisa lo que escribió.
 *
 * @param opciones.proyecto  La fila del proyecto del que hablaron, o null.
 * @returns {{ seguir: boolean, motivo: string, mensaje: string }}
 */
async function redactar(mensajes, { config, proyecto, horarios = [], situacion, ahora = Date.now() }) {
  const openai = obtenerClienteOpenAI();
  const empresa = (config.nombre_agencia || '').trim() || 'la empresa';
  const lista = mensajes.filter(m => !TIPOS_INTERNOS.includes(m.tipo_mensaje));
  const queSituacion = situacion || situacionDe(lista);

  // Los mensajes van enteros. La primera versión los cortaba a 400 letras y
  // el modelo, al ver una frase por la mitad, se puso a terminarla: salieron
  // seguimientos que empezaban con "50% y puedes financiar 24 cuotas".
  const conversacion = lista.slice(-14).map(m => {
    const texto = String(m.contenido_mensaje || '').replace(/\s+/g, ' ').trim();
    return {
      quien: m.remitente === 'usuario' ? 'CLIENTE' : 'TÚ',
      texto: texto.length > 1200 ? `${texto.slice(0, 1200)} […sigue]` : texto,
    };
  });

  const datos = hechosSinDecir(proyecto, lista, ahora);
  const ofrecer = queSituacion === 'eligiendo_horario' ? horarios : [];

  const entrada = {
    encargo: encargoPara(queSituacion, {
      hayDatos: datos.length > 0, hayHorarios: ofrecer.length > 0, hayProyecto: Boolean(proyecto),
    }),
    proyecto: proyecto ? proyecto.nombre : null,
    datos_que_todavia_no_le_diste: datos,
    conversacion,
  };
  if (ofrecer.length) entrada.horarios_para_ofrecer = ofrecer;

  const mensajesAlModelo = [
    { role: 'system', content: instrucciones((config.nombre_agente || '').trim(), empresa) },
    { role: 'user', content: JSON.stringify(entrada) },
  ];
  const textoDeLaConversacion = conversacion.map(c => c.texto).join(' ');

  let problema = null;

  // Dos intentos: el segundo le dice qué estuvo mal en el primero.
  for (let intento = 0; intento < 2; intento++) {
    const respuesta = await openai.chat.completions.create({
      model: MODELO,
      messages: mensajesAlModelo,
      response_format: { type: 'json_schema', json_schema: { name: 'seguimiento', strict: true, schema: ESQUEMA } },
      ...parametrosDelModelo(MODELO),
    });

    const crudo = respuesta && respuesta.choices && respuesta.choices[0] && respuesta.choices[0].message.content;
    let salida;
    try { salida = JSON.parse(crudo || '{}'); } catch { salida = {}; }

    const motivo = repararEscapes(salida.motivo).replace(/\s+/g, ' ').trim();
    if (!salida.seguir) return { seguir: false, motivo: motivo || 'el modelo decidió no escribirle', mensaje: '' };

    const mensaje = limpiarWhatsApp(repararEscapes(salida.mensaje).trim());
    problema = revisarMensaje(mensaje, { horarios: ofrecer, conversacion: textoDeLaConversacion });
    if (!problema) return { seguir: true, motivo, mensaje };

    mensajesAlModelo.push(
      { role: 'assistant', content: crudo || '' },
      { role: 'user', content: `Ese mensaje no puede salir: ${problema}. Escríbelo de nuevo cumpliendo el encargo.` },
    );
  }

  // Mejor ninguno que uno malo.
  return { seguir: false, motivo: `no pasó la revisión: ${problema}`, mensaje: '' };
}

// ── La corrida ──────────────────────────────────────────────────────

async function traerMensajes(supabase, desdeISO) {
  let filas = [];
  let desde = 0;
  for (;;) {
    const { data, error } = await supabase
      .from('mensajes_whatsapp')
      .select('id, numero_telefono, remitente, contenido_mensaje, tipo_mensaje, recibido_en')
      .gte('recibido_en', desdeISO)
      .order('recibido_en', { ascending: true })
      .range(desde, desde + 999);
    if (error) throw error;
    if (!data || data.length === 0) break;
    filas = filas.concat(data);
    if (data.length < 1000) break;
    desde += 1000;
  }
  return filas;
}

/**
 * Aparta el turno ANTES de mandar, para que dos corridas a la vez no le
 * escriban dos veces a la misma persona.
 *
 * Vercel avisa que puede disparar un mismo cron más de una vez, y entre leer
 * la conversación y mandar pasan varios segundos de modelo. La tabla no tiene
 * una restricción que lo impida, así que se resuelve como un desempate:
 * cada corrida guarda su fila, las dos miran cuántas hay, y solo sigue la que
 * guardó primero. La otra borra la suya y no manda nada.
 *
 * @returns el id de la fila apartada, o null si no hay que mandar.
 */
async function apartarTurno(supabase, numero, texto, ultimoVisto) {
  // Si escribió mientras se redactaba, ya no es una conversación en silencio.
  const { data: ahoraMismo } = await supabase.from('mensajes_whatsapp')
    .select('id').eq('numero_telefono', numero).order('id', { ascending: false }).limit(1);
  if (ahoraMismo && ahoraMismo[0] && ahoraMismo[0].id !== ultimoVisto.id) return null;

  const { data: fila, error } = await supabase.from('mensajes_whatsapp').insert({
    numero_telefono: numero,
    contenido_mensaje: texto,
    remitente: 'asistente',
    tipo_mensaje: TIPO_SEGUIMIENTO,
    procesado: 1,
  }).select('id').single();
  if (error || !fila) {
    console.error('[Seguimiento] No se pudo apartar el turno:', error && error.message);
    return null;
  }

  const { data: nuevas } = await supabase.from('mensajes_whatsapp')
    .select('id, remitente, tipo_mensaje').eq('numero_telefono', numero).gt('id', ultimoVisto.id).order('id');

  const otroSeguimiento = (nuevas || []).find(m => m.tipo_mensaje === TIPO_SEGUIMIENTO && m.id < fila.id);
  const escribioElCliente = (nuevas || []).some(m => m.remitente === 'usuario');

  if (otroSeguimiento || escribioElCliente) {
    await supabase.from('mensajes_whatsapp').delete().eq('id', fila.id);
    return null;
  }

  return fila.id;
}

async function soltarTurno(supabase, id) {
  const { error } = await supabase.from('mensajes_whatsapp').delete().eq('id', id);
  if (error) console.error('[Seguimiento] Quedó guardado un seguimiento que no se envió:', error.message);
}

/**
 * Revisa las conversaciones y les hace el seguimiento que les toque.
 *
 * @param opciones.simular  Decide y redacta, pero no manda ni guarda nada.
 * @param opciones.ahora    Para simular una corrida en otro momento.
 */
async function correrSeguimiento(opciones = {}) {
  const supabase = opciones.supabase || obtenerSupabase();
  const ahora = opciones.ahora || Date.now();
  const simular = Boolean(opciones.simular);
  const empezo = Date.now();

  // Simular sigue sirviendo (no manda ni guarda nada); mandar de verdad, no.
  // Va antes de tocar la base: apagado quiere decir que no hace nada.
  if (!simular && !SEGUIMIENTO_ENCENDIDO) {
    return { apagado: true, revisadas: 0, enviados: 0, plantillas: 0, descartados: 0, detalle: [] };
  }

  const { data: config, error } = await supabase
    .from('configuracion_agencia').select('*').order('id').limit(1).single();
  if (error) throw error;

  const plantilla = (process.env.TWILIO_PLANTILLA_SEGUIMIENTO || '').trim();
  // Sin plantilla no hace falta mirar más atrás de una semana: alcanza para
  // la ventana de 24 horas y para contar los seguimientos recientes.
  const diasAtras = plantilla ? DIAS_MAXIMOS_PARA_PLANTILLA + 1 : 8;
  const desde = new Date(ahora - diasAtras * 86400000).toISOString();
  const desdeVisitas = new Date(ahora - 5 * 3600000 - DIAS_DESPUES_DE_UNA_VISITA * 86400000).toISOString().slice(0, 10);

  const [mensajes, visitas, avisos, proyectos] = await Promise.all([
    traerMensajes(supabase, desde),
    supabase.from('visitas').select('numero_telefono, estado, fecha_visita')
      .gte('fecha_visita', `${desdeVisitas}T00:00:00`).neq('estado', 'cancelada'),
    supabase.from('mensajes_whatsapp').select('respuesta_ia')
      .eq('tipo_mensaje', 'aviso').gte('recibido_en', new Date(ahora - 2 * 86400000).toISOString()),
    supabase.from('proyectos').select('*').eq('activo', true).order('orden'),
  ]);

  const conVisita = new Set((visitas.data || []).map(v => v.numero_telefono));

  const conLaAsesora = new Set();
  for (const fila of avisos.data || []) {
    try {
      const meta = JSON.parse(fila.respuesta_ia || '{}');
      if (['cliente_te_necesita', 'cliente_en_el_lugar', 'agente_sin_respuesta'].includes(meta.tipo) && meta.cliente) {
        conLaAsesora.add(meta.cliente);
      }
    } catch { /* un aviso ilegible no frena el seguimiento */ }
  }

  const fichasDeProyectos = proyectos.data || [];
  const nombresDeProyectos = fichasDeProyectos.map(p => p.nombre);
  // El nombre de la dueña, igual que lo arma el agente: para reconocer
  // "quería comunicarme con Pamela" como un pedido de hablar con ella.
  const nombresDeLaCasa = [String(config.nombre_agencia || '').trim().split(/\s+/)[0]].filter(Boolean);

  const porNumero = new Map();
  for (const m of mensajes) {
    if (TIPOS_INTERNOS.includes(m.tipo_mensaje)) continue;
    if (!porNumero.has(m.numero_telefono)) porNumero.set(m.numero_telefono, []);
    porNumero.get(m.numero_telefono).push(m);
  }

  const resultado = { revisadas: porNumero.size, enviados: 0, plantillas: 0, descartados: 0, detalle: [] };
  let horarios = null;

  for (const [numero, lista] of porNumero) {
    const veredicto = evaluarConversacion(lista, {
      ahora,
      tieneVisita: conVisita.has(numero),
      laTieneLaAsesora: conLaAsesora.has(numero),
      nombres: nombresDeLaCasa,
    });
    if (!veredicto.camino) continue;

    if (!simular && Date.now() - empezo > PRESUPUESTO_MS) {
      resultado.quedaron_para_despues = (resultado.quedaron_para_despues || 0) + 1;
      continue;
    }

    // 1 de cada 13 contactos llega con una identidad de Meta en vez de un
    // número. A esos no se les puede escribir primero: no tiene sentido
    // redactarles nada.
    if (!esAlcanzable(numero)) continue;

    // La fila más nueva por id, que es contra lo que se compara al apartar el
    // turno. Ordenadas por hora, dos filas del mismo instante pueden venir
    // cruzadas.
    const ultimoVisto = lista.reduce((a, b) => (b.id > a.id ? b : a));
    const proyectoNombre = proyectoReciente(lista, nombresDeProyectos);

    // ── Fuera de las 24 horas: solo con plantilla ──
    if (veredicto.camino === 'plantilla') {
      if (!plantilla || resultado.plantillas >= MAXIMO_DE_PLANTILLAS_POR_CORRIDA) continue;

      const variables = {
        1: (config.nombre_agente || '').trim() || 'tu asesora',
        2: (config.nombre_agencia || '').trim() || 'la inmobiliaria',
        3: proyectoNombre || 'nuestros proyectos',
      };
      const texto = TEXTO_DE_LA_PLANTILLA.replace(/\{\{(\d)\}\}/g, (_, n) => variables[n]);

      if (!simular) {
        const turno = await apartarTurno(supabase, numero, texto, ultimoVisto);
        if (!turno) continue;

        const envio = await enviarPlantillaWhatsApp(numero, plantilla, variables);
        if (!envio.ok) {
          await soltarTurno(supabase, turno);
          resultado.detalle.push({ numero, camino: 'plantilla', enviado: false, motivo: `envio_${envio.codigoError}` });
          continue;
        }
      }
      resultado.plantillas++;
      resultado.detalle.push({ numero, camino: 'plantilla', enviado: !simular, mensaje: texto });
      continue;
    }

    // ── Dentro de las 24 horas: un mensaje escrito para esta conversación ──
    if (resultado.enviados >= MAXIMO_POR_CORRIDA) continue;

    try {
      if (!horarios) horarios = await proximosHorarios(supabase, config, simular ? Date.now() : ahora);
      const proyecto = fichasDeProyectos.find(p => p.nombre === proyectoNombre) || null;
      const borrador = await redactar(lista, { config, proyecto, horarios, situacion: veredicto.situacion, ahora });

      if (!borrador.seguir) {
        resultado.descartados++;
        resultado.detalle.push({
          numero, camino: 'mensaje', enviado: false, situacion: veredicto.situacion, motivo: borrador.motivo,
        });
        continue;
      }

      if (!simular) {
        const turno = await apartarTurno(supabase, numero, borrador.mensaje, ultimoVisto);
        if (!turno) continue;

        const envio = await enviarMensajeWhatsApp(numero, borrador.mensaje);
        if (!envio.ok) {
          // Se suelta el turno: en la próxima corrida se vuelve a intentar, y
          // la ventana de 24 horas ya le pone tope a los reintentos.
          await soltarTurno(supabase, turno);
          resultado.detalle.push({ numero, camino: 'mensaje', enviado: false, motivo: `envio_${envio.codigoError}` });
          continue;
        }
      }

      resultado.enviados++;
      resultado.detalle.push({
        numero, camino: 'mensaje', enviado: !simular, situacion: veredicto.situacion,
        mensaje: borrador.mensaje, motivo: borrador.motivo,
      });
    } catch (err) {
      console.error(`[Seguimiento] Falló con ···${String(numero).slice(-4)}:`, err.message);
      resultado.detalle.push({ numero, camino: 'mensaje', enviado: false, motivo: 'error' });
    }
  }

  console.log(`[Seguimiento] ${simular ? 'SIMULACIÓN — ' : ''}revisadas ${resultado.revisadas}, `
    + `mensajes ${resultado.enviados}, plantillas ${resultado.plantillas}, descartadas por el modelo ${resultado.descartados}`);

  return resultado;
}

/**
 * Cuántos seguimientos salieron, cuántos de esos clientes volvieron a
 * escribir, y los últimos tal como se mandaron.
 *
 * "Respondieron" es el único número que dice si esto sirve, y la lista es
 * para que la dueña pueda leer qué anda diciendo el agente por su cuenta.
 */
async function estadisticas(supabase, dias = 7) {
  const desde = new Date(Date.now() - dias * 86400000).toISOString();
  const mensajes = await traerMensajes(supabase, desde);

  const seguimientos = mensajes.filter(m => m.tipo_mensaje === TIPO_SEGUIMIENTO);
  const conRespuesta = seguimientos.map(s => ({
    numero_telefono: s.numero_telefono,
    mensaje: s.contenido_mensaje,
    enviado_en: s.recibido_en,
    respondio: mensajes.some(m => m.numero_telefono === s.numero_telefono
      && m.remitente === 'usuario' && m.recibido_en > s.recibido_en),
  }));

  return {
    dias,
    enviados: conRespuesta.length,
    respondieron: conRespuesta.filter(s => s.respondio).length,
    ultimos: conRespuesta.reverse().slice(0, 15),
  };
}

module.exports = {
  TIPO_SEGUIMIENTO,
  SEGUIMIENTO_ENCENDIDO,
  TEXTO_DE_LA_PLANTILLA,
  HORAS_DE_SILENCIO,
  HORAS_SI_LO_IBA_A_PENSAR,
  MAXIMO_POR_SEMANA,
  evaluarConversacion,
  situacionDe,
  proyectoReciente,
  hechosSinDecir,
  yaVencio,
  repararEscapes,
  revisarMensaje,
  encargoPara,
  redactar,
  proximosHorarios,
  correrSeguimiento,
  estadisticas,
};
