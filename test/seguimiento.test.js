const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const seg = require('../server/services/seguimiento');
const avisos = require('../server/services/avisos');
const { seVaAPensar } = require('../server/utils/conversacion');
const { lineasConVoseo } = require('./ayudas/voseo');

// ═══════════════════════════════════════════════════════════════════
//  Por qué existe el seguimiento
//
//  Medido el 2 de diciembre: 246 conversaciones sin visita y a ninguna se le
//  volvió a escribir nunca. El agente contestaba bien y después se quedaba
//  esperando para siempre.
//
//  Es lo único que el agente manda sin que nadie le haya escrito primero, así
//  que lo que se prueba acá es sobre todo a quién NO se le escribe.
// ═══════════════════════════════════════════════════════════════════

const AHORA = Date.parse('2026-12-02T20:00:00Z'); // 15:00 en Ica
const hace = (horas) => new Date(AHORA - horas * 3600000).toISOString();

const cliente = (texto, horas, extra = {}) => ({
  remitente: 'usuario', contenido_mensaje: texto, tipo_mensaje: 'texto', recibido_en: hace(horas), ...extra,
});
const agente = (texto, horas, extra = {}) => ({
  remitente: 'asistente', contenido_mensaje: texto, tipo_mensaje: 'texto', recibido_en: hace(horas), ...extra,
});

/** Preguntó, se le contestó y calló hace `horas`. */
const colgada = (horas) => [
  cliente('¡Hola! Quiero más información de las Urbanización Torres de Parcona', horas + 0.2),
  agente('¡Hola! La urbanización está en la 1era cuadra de Av. 28 de Julio.', horas + 0.19),
  cliente('Cuanto mide el lote', horas + 0.01),
  agente('Los lotes tienen un área desde 109 m².', horas),
];

const evaluar = (mensajes, contexto = {}) => seg.evaluarConversacion(mensajes, { ahora: AHORA, ...contexto });

// ── A quién le toca ─────────────────────────────────────────────────

test('una conversación en silencio dentro de las 24 horas recibe un mensaje', () => {
  const r = evaluar(colgada(5));
  assert.strictEqual(r.camino, 'mensaje');
  assert.strictEqual(r.situacion, 'pregunto_y_callo');
});

test('a los veinte minutos no es una conversación colgada', () => {
  assert.deepStrictEqual(
    [evaluar(colgada(0.3)).camino, evaluar(colgada(0.3)).motivo],
    [null, 'todavia_es_pronto'],
  );
  assert.strictEqual(evaluar(colgada(seg.HORAS_DE_SILENCIO + 0.1)).camino, 'mensaje');
});

test('pasadas las 24 horas ya no sale un mensaje libre: solo plantilla', () => {
  // WhatsApp descarta lo que se manda fuera de la ventana y Twilio igual
  // contesta que lo aceptó. Por eso se decide acá y no se "prueba a ver".
  assert.strictEqual(evaluar(colgada(23)).camino, 'mensaje');
  assert.strictEqual(evaluar(colgada(23.6)).camino, 'plantilla');
  assert.strictEqual(evaluar(colgada(30)).camino, 'plantilla');
  assert.deepStrictEqual(evaluar(colgada(30 * 24)), { camino: null, motivo: 'demasiado_viejo' });
});

test('la ventana se cuenta desde el último mensaje DEL CLIENTE, no del agente', () => {
  // El agente contestó hace 3 horas, pero el cliente escribió hace 25: está
  // fuera de la ventana aunque el último mensaje de la conversación sea reciente.
  const mensajes = [cliente('Info', 25), agente('Claro, te cuento…', 3)];
  assert.strictEqual(evaluar(mensajes).camino, 'plantilla');
});

// ── A quién NO se le escribe ────────────────────────────────────────

test('con visita agendada no hay nada que retomar', () => {
  assert.deepStrictEqual(evaluar(colgada(5), { tieneVisita: true }), { camino: null, motivo: 'tiene_visita' });
});

test('si pidió hablar con la asesora, el agente no se mete en el medio', () => {
  assert.strictEqual(evaluar(colgada(5), { laTieneLaAsesora: true }).motivo, 'lo_tiene_la_asesora');

  // Y aunque el aviso no esté a mano: lo dijo en la conversación.
  const pidio = [...colgada(5), cliente('Me puedes brindar el WhatsApp de ella', 4), agente('Claro, ya le avisé.', 4)];
  assert.strictEqual(evaluar(pidio, { nombres: ['Pamela'] }).motivo, 'pidio_una_persona');
});

test('si la dueña ya le contestó a mano, la conversación es de ella', () => {
  // Contactos ···2545 y ···7708 del 30 de noviembre: Pamela les escribió
  // "te saluda Pamela asesora del proyecto". Un seguimiento del agente encima
  // de eso es dos personas hablándole a la vez.
  const mensajes = [...colgada(5), agente('Hola, te saluda Pamela asesora del proyecto', 4, { tipo_mensaje: 'manual' })];
  assert.deepStrictEqual(evaluar(mensajes), { camino: null, motivo: 'la_lleva_la_asesora' });
});

test('un solo seguimiento por silencio', () => {
  const mensajes = [...colgada(8), agente('Hola, ¿te gustaría conocerlo en persona?', 5, { tipo_mensaje: 'seguimiento' })];
  assert.deepStrictEqual(evaluar(mensajes), { camino: null, motivo: 'ya_se_le_hizo' });
});

test('si contestó al seguimiento y volvió a callar, le toca otro; al tercero de la semana, no', () => {
  const unaVuelta = [
    ...colgada(60),
    agente('Hola, ¿te gustaría conocerlo en persona?', 50, { tipo_mensaje: 'seguimiento' }),
    cliente('Sí pero más adelante, cuánto es la inicial', 6),
    agente('La inicial es del 50%.', 5.9),
  ];
  assert.strictEqual(evaluar(unaVuelta).camino, 'mensaje');

  const dosVueltas = [
    ...colgada(100),
    agente('Hola, primer seguimiento de la semana', 90, { tipo_mensaje: 'seguimiento' }),
    cliente('ok', 70),
    agente('Perfecto.', 69.9),
    agente('Hola, segundo seguimiento de la semana', 60, { tipo_mensaje: 'seguimiento' }),
    cliente('Y tienen título?', 6),
    agente('Sí, te cuento…', 5.9),
  ];
  assert.deepStrictEqual(evaluar(dosVueltas), { camino: null, motivo: 'tope_de_la_semana' });
});

test('al que dijo que no, no se le insiste', () => {
  for (const frase of ['No me interesa gracias', 'ya no quiero', 'Ya compré en otro lado', 'no me escriban más', 'Número equivocado']) {
    const mensajes = [...colgada(6), cliente(frase, 5), agente('Entendido.', 5)];
    assert.strictEqual(evaluar(mensajes).motivo, 'dijo_que_no', frase);
  }
});

test('un propietario con sus cuotas o alguien que busca alquilar no es una venta colgada', () => {
  const propietario = [cliente('Soy propietaria, quiero pagar mi cuota', 5), agente('Le aviso a la asesora.', 5)];
  assert.strictEqual(evaluar(propietario).motivo, 'no_es_comprador');

  const alquiler = [cliente('Tienen departamentos en alquiler?', 5), agente('Le aviso a la asesora.', 5)];
  assert.strictEqual(evaluar(alquiler).motivo, 'no_es_comprador');
});

test('si el agente falló y no le contestó, eso no se arregla con un seguimiento', () => {
  // 2 de diciembre: la cuenta de OpenAI se quedó sin saldo. El que escribe
  // ahí recibe una disculpa y queda una fila "[Error: falla de OpenAI]".
  const mensajes = [cliente('Hola, precio?', 5), agente('[Error: falla de OpenAI]', 5)];
  assert.deepStrictEqual(evaluar(mensajes), { camino: null, motivo: 'quedo_sin_respuesta' });
});

test('los avisos a la dueña y lo que ella escribe no cuentan como conversación', () => {
  const mensajes = [
    { remitente: 'usuario', contenido_mensaje: 'hola', tipo_mensaje: 'duena', recibido_en: hace(5) },
    { remitente: 'asistente', contenido_mensaje: 'Tu resumen…', tipo_mensaje: 'aviso', recibido_en: hace(5) },
  ];
  assert.deepStrictEqual(evaluar(mensajes), { camino: null, motivo: 'nunca_escribio' });
});

// ── En qué quedó la conversación ────────────────────────────────────

test('la situación sale de lo que pasó, y de eso depende qué se le escribe', () => {
  assert.strictEqual(seg.situacionDe([
    cliente('¡Hola! Quiero más información de las Urbanización Torres de Parcona', 5),
    agente('¡Hola! Te cuento…', 5),
  ]), 'solo_la_ficha');

  assert.strictEqual(seg.situacionDe(colgada(5)), 'pregunto_y_callo');

  // Contacto ···7298, el del "11:30 ya no está disponible".
  assert.strictEqual(seg.situacionDe([
    cliente('A la una no podría', 5.1),
    agente('Te puedo reservar hoy a las 13:30 o a las 14:00. ¿Cuál te queda mejor?', 5.1),
    cliente('Quizás mañana entonces', 5),
    agente('Para mañana tengo más opciones. Te puedo ofrecer a las 09:00 o 09:30.', 5),
  ]), 'eligiendo_horario');

  // Contacto ···7708.
  assert.strictEqual(seg.situacionDe([
    cliente('Cuanto es la inicial', 5.1),
    agente('La inicial es del 50%.', 5.1),
    cliente('Ohh ya la inicial es con el 50% del valor, voy a consultarlo con mi esposo, nos dijerok q era menos', 5),
    agente('Entiendo. Te puedo reservar una visita hoy a las 12:00 o 12:30.', 5),
  ]), 'lo_iba_a_pensar');
});

test('lo último que dijo manda: de elegir hora a "lo converso con mi esposa"', () => {
  assert.strictEqual(seg.situacionDe([
    cliente('mañana a las 10', 5.1),
    agente('Perfecto, mañana a las 10:00. ¿Tu nombre completo?', 5.1),
    cliente('mejor lo voy a conversar con mi esposa', 5),
    agente('Claro, sin problema.', 5),
  ]), 'lo_iba_a_pensar');
});

test('"consultarlo con mi esposo" es irse a pensar, con el "lo" pegado', () => {
  // El detector buscaba "consultar con mi" y la gente escribe "consultarlo".
  assert.ok(seVaAPensar('voy a consultarlo con mi esposo'));
  assert.ok(seVaAPensar('Voy a conversarlo con mi familia'));
  assert.ok(seVaAPensar('lo voy a consultar con mi hermano'));
});

test('al que se fue a conversarlo se le da tiempo de conversarlo', () => {
  const mensajes = (horas) => [
    cliente('Cuanto es la inicial', horas + 0.1),
    agente('La inicial es del 50%.', horas + 0.1),
    cliente('voy a consultarlo con mi esposo', horas),
    agente('Claro, conversen tranquilos.', horas),
  ];
  assert.strictEqual(evaluar(mensajes(3)).motivo, 'todavia_es_pronto');
  assert.strictEqual(evaluar(mensajes(seg.HORAS_SI_LO_IBA_A_PENSAR + 0.5)).camino, 'mensaje');
});

// ── A nadie se le pasa la ventana ───────────────────────────────────

test('con las corridas del cron, toda conversación tiene una dentro de sus 24 horas', () => {
  // Vercel dispara cada cron en cualquier minuto de su hora. Para cada minuto
  // del día en que un cliente puede callarse, tiene que haber una corrida
  // cuya hora ENTERA caiga después de la espera y antes de que cierre la
  // ventana. Si alguien cambia los horarios o sube la espera, esto avisa.
  const vercel = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'vercel.json'), 'utf8'));
  const horasDeIca = vercel.crons
    .filter(c => c.path === '/api/cron/seguimiento')
    .map(c => (Number(c.schedule.split(' ')[1]) + 24 - 5) % 24);

  assert.ok(horasDeIca.length >= 2, 'tiene que haber más de una corrida al día');

  // Las corridas, en minutos desde la medianoche de hoy, para hoy y mañana.
  const corridas = [0, 1].flatMap(dia => horasDeIca.map(h => dia * 1440 + h * 60));

  for (const espera of [seg.HORAS_DE_SILENCIO, seg.HORAS_SI_LO_IBA_A_PENSAR]) {
    for (let t = 0; t < 1440; t++) {
      const desde = t + espera * 60;
      const hasta = t + 23.5 * 60;
      const alcanza = corridas.some(c => c >= desde && c + 59 < hasta);
      assert.ok(alcanza, `quien calla a las ${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')} `
        + `(espera de ${espera} h) no tiene ninguna corrida dentro de su ventana`);
    }
  }

  // Y ninguna corrida cae en una hora en la que no se le escribe a un cliente.
  const fuente = fs.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'cron.js'), 'utf8');
  const franja = fuente.match(/FRANJA_DE_SEGUIMIENTO = \{ desde: (\d+), hasta: (\d+) \}/);
  assert.ok(franja, 'la ruta del seguimiento tiene que tener franja horaria');
  for (const h of horasDeIca) {
    assert.ok(h >= Number(franja[1]) && h < Number(franja[2]), `la corrida de las ${h}:00 cae fuera de la franja`);
  }
});

test('la ruta del seguimiento existe, va antes de la genérica y no corre con un HEAD', () => {
  // El 2 de diciembre un HEAD "para ver si la ruta existía" mandó un mensaje
  // de verdad: Express atiende HEAD con el manejador de GET.
  const fuente = fs.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'cron.js'), 'utf8');
  const suya = fuente.indexOf("router.get('/seguimiento'");
  const generica = fuente.indexOf("router.get('/:momento'");

  assert.ok(suya > 0 && generica > 0);
  assert.ok(suya < generica, "'/seguimiento' tiene que registrarse antes que '/:momento'");
  assert.strictEqual((fuente.match(/req\.method !== 'GET'/g) || []).length, 2);
});

// ── De qué proyecto se le habla ─────────────────────────────────────

const PROYECTOS = ['Condominio Hacienda Chacarilla', 'Condominio Campestre Pecano Real', 'Condominio Campestre Trébol Club',
  'Condominio Viñedos de Parcona', 'Urbanización Torres de Parcona'];

test('el proyecto es el del final de la conversación, no el del primer mensaje', () => {
  // Contacto ···5019: entró por el anuncio de Torres de Parcona y terminó
  // preguntando por las casas de Pecano Real. La primera versión le pasaba al
  // modelo la ficha de Torres y el modelo decidió no escribirle.
  const mensajes = [
    cliente('¡Hola! Quiero más información de las Urbanización Torres de Parcona', 6),
    agente('¡Hola! La *Urbanización Torres de Parcona* está en Av. 28 de Julio.', 6),
    cliente('Y tienen casas?', 5.5),
    agente('Casas hay en el *Condominio Campestre Pecano Real*.', 5.5),
    cliente('O cuando será la entrega', 5),
    agente('Las entregas de las casas en el *Condominio Campestre Pecano Real* son por etapas.', 5),
  ];
  assert.strictEqual(seg.proyectoReciente(mensajes, PROYECTOS), 'Condominio Campestre Pecano Real');
});

test('un mensaje que nombra todos los proyectos no dice cuál le interesa', () => {
  const mensajes = [
    cliente('Info de Hacienda Chacarilla', 6),
    agente('El *Condominio Hacienda Chacarilla* está en San Juan Bautista.', 6),
    cliente('cual es la diferencia entre esos proyectos?', 5),
    agente('Te resumo: Hacienda Chacarilla, Pecano Real, Trébol Club, Viñedos y Torres.', 5),
  ];
  assert.strictEqual(seg.proyectoReciente(mensajes, PROYECTOS), 'Condominio Hacienda Chacarilla');
});

// ── Qué datos se le pueden dar ──────────────────────────────────────

const TORRES = {
  nombre: 'Urbanización Torres de Parcona',
  descripcion: 'Últimos lotes para primera vivienda. Cerca de colegios, hospitales y la municipalidad.',
  precio_desde: 'Desde S/65,000. Al contado S/60,000.',
  area_desde: '109 m²',
  caracteristicas: '! Últimos lotes !\nAgua, luz y desagüe instalados\nA 3 minutos de la Curva y 10 de la plaza de armas',
  financiamiento: 'Inicial 50% (S/32,500) y 24 cuotas de S/1,355',
  estado_comercial: 'Entrega inmediata. Los lotes disponibles son de la 3ra etapa de la urbanización.',
  entrega_titulo: 'Partida registral y habilitación urbana inscritas. Independización y títulos EN PROCESO, previstos para noviembre de 2026.',
};

test('no se le repite lo que el agente ya le dijo', () => {
  // En la primera simulación, nueve de doce seguimientos decían "agua, luz y
  // desagüe instalados", incluso a quien se lo acababan de decir.
  const yaLoSabe = [
    cliente('Info', 6),
    agente('Los lotes miden desde 109 m² y ya cuentan con agua, luz y desagüe instalados.', 6),
  ];
  const datos = seg.hechosSinDecir(TORRES, yaLoSabe, AHORA);

  assert.ok(!datos.some(d => /desag/i.test(d)), 'los servicios ya se los dijo');
  assert.ok(!datos.some(d => /109/.test(d)), 'el área ya se la dijo');
  assert.ok(datos.some(d => /3ra etapa/.test(d)), 'la entrega todavía no');

  const noLoSabe = [cliente('Info', 6), agente('Está en la 1era cuadra de Av. 28 de Julio.', 6)];
  assert.ok(seg.hechosSinDecir(TORRES, noLoSabe, AHORA).some(d => /desag/i.test(d)));
});

test('en un seguimiento no se habla de plata', () => {
  // Hay proyectos con dos precios al contado distintos cargados. Mientras eso
  // no se resuelva, un mensaje que nadie pidió no es el lugar para un precio.
  const datos = seg.hechosSinDecir(TORRES, [cliente('Info', 6)], AHORA);
  assert.ok(datos.length > 0);
  assert.ok(!datos.some(d => /S\//.test(d)), `salió un monto: ${datos.join(' | ')}`);
});

test('una fecha que ya pasó no se usa para convencer a nadie', () => {
  // "Títulos previstos para noviembre de 2026", dicho en diciembre.
  assert.strictEqual(seg.yaVencio('previstos para noviembre de 2026', AHORA), true);
  assert.strictEqual(seg.yaVencio('entrega diciembre 2026', AHORA), false);
  assert.strictEqual(seg.yaVencio('entrega en diciembre del 2027', AHORA), false);
  assert.strictEqual(seg.yaVencio('Entrega inmediata', AHORA), false);

  const datos = seg.hechosSinDecir(TORRES, [cliente('Info', 6)], AHORA);
  assert.ok(!datos.some(d => /noviembre/i.test(d)), 'el título con fecha vencida no puede ir');
});

test('sin proyecto no hay datos, y el encargo prohíbe inventarlos', () => {
  assert.deepStrictEqual(seg.hechosSinDecir(null, colgada(5), AHORA), []);

  const encargo = seg.encargoPara('solo_la_ficha', { hayDatos: false, hayHorarios: false, hayProyecto: false });
  assert.match(encargo, /no inventes ninguno/);
  assert.match(encargo, /no nombres ninguno/);
});

test('los horarios solo se ofrecen a quien estaba eligiendo horario', () => {
  const con = seg.encargoPara('eligiendo_horario', { hayDatos: true, hayHorarios: true, hayProyecto: true });
  assert.match(con, /horarios_para_ofrecer/);

  const sin = seg.encargoPara('eligiendo_horario', { hayDatos: true, hayHorarios: false, hayProyecto: true });
  assert.match(sin, /No nombres horarios tú/);

  for (const situacion of ['solo_la_ficha', 'pregunto_y_callo', 'lo_iba_a_pensar']) {
    const encargo = seg.encargoPara(situacion, { hayDatos: true, hayHorarios: true, hayProyecto: true });
    assert.doesNotMatch(encargo, /horarios_para_ofrecer/, situacion);
  }
});

// ── Lo que se revisa antes de que salga ─────────────────────────────

const BUENO = 'Hola, los lotes de *Torres de Parcona* son de entrega inmediata. ¿Te gustaría ir a conocerlos en persona estos días?';

test('un mensaje bien escrito pasa la revisión', () => {
  assert.strictEqual(seg.revisarMensaje(BUENO), null);
  assert.strictEqual(seg.revisarMensaje(
    'Hola, para tu visita me quedan hoy a las 15:00 o mañana jueves a las 09:00. ¿Cuál te separo?',
    { horarios: ['hoy a las 15:00', 'mañana jueves a las 09:00'] },
  ), null);
});

test('un horario que no se le dio al modelo es un horario inventado', () => {
  // De acá salió la queja original: "agendó para un horario y después dijo
  // que no estaba disponible". En un seguimiento no puede volver a pasar.
  const inventado = 'Hola, para tu visita me quedan mañana a las 08:00 o a las 16:30. ¿Cuál te separo mejor?';
  assert.match(seg.revisarMensaje(inventado, { horarios: ['hoy a las 15:00'] }), /horario que no se le dio \(08:00\)/);
  assert.match(seg.revisarMensaje(inventado), /horario que no se le dio/);

  const dia = 'Hola, los lotes son de entrega inmediata. ¿Te gustaría ir a conocerlos este viernes en persona?';
  assert.match(seg.revisarMensaje(dia), /día que no se le dio \(viernes\)/);
});

test('un monto que no estaba en la conversación no sale', () => {
  const conPrecio = 'Hola, te cuento que al contado el lote queda en S/59,900 nada más. ¿Te gustaría ir a conocerlo en persona?';
  assert.match(seg.revisarMensaje(conPrecio, { conversacion: 'El lote está desde S/65,000' }), /monto que no estaba/);
  assert.strictEqual(seg.revisarMensaje(conPrecio, { conversacion: 'Al contado desde S/59,900' }), null);
});

test('las frases de recordatorio automático no salen', () => {
  for (const frase of [
    'Hola, solo quería saber si sigues interesado en el proyecto de Parcona. ¿Te gustaría ir a conocerlo en persona?',
    'Hola, te escribo para hacer seguimiento a tu consulta del lote de ayer. ¿Te gustaría ir a conocerlo en persona?',
    'Hola, no he recibido respuesta a mi mensaje anterior sobre el lote. ¿Te gustaría ir a conocerlo en persona?',
    'Hola, espero que estés bien. Te cuento que los lotes son de entrega inmediata. ¿Te gustaría conocerlos?',
  ]) {
    assert.match(String(seg.revisarMensaje(frase)), /recordatorio automático/, frase);
  }
});

test('un mensaje cortado, sin pregunta o con voseo no sale', () => {
  // Visto en la simulación: "50% y puedes financiar 24 cuotas de S/1,355…".
  // El modelo recibió un mensaje recortado y se puso a terminarlo.
  assert.match(seg.revisarMensaje('50% y puedes financiar el resto en cuotas. Los lotes tienen agua y luz. ¿Te gustaría visitarlos?'), /no empieza saludando/);
  assert.match(seg.revisarMensaje('Hola, los lotes son de entrega inmediata y están cerca de colegios y hospitales de la zona.'), /pregunta/);
  assert.match(seg.revisarMensaje('Hola, ¿vamos?'), /demasiado corto/);
  assert.match(seg.revisarMensaje('Hola, si querés te cuento más del proyecto y lo coordinamos. ¿Te gustaría ir a conocerlo en persona?'), /voseo/);
});

test('los acentos que el modelo rompe al escribir JSON se arreglan, y lo que no, no sale', () => {
  // Textual de la simulación: "confirm\u0000f3" y "Urbanizaci\u000f3n".
  assert.strictEqual(seg.repararEscapes('confirm\u0000f3 la Urbanizaci\u000f3n y est\u000e1'), 'confirmó la Urbanización y está');
  assert.strictEqual(seg.repararEscapes(BUENO), BUENO);

  const roto = `Hola, los lotes son de entrega inmediata\u0007. ¿Te gustaría ir a conocerlos en persona estos días?`;
  assert.match(seg.revisarMensaje(roto), /caracteres rotos/);
});

// ── El interruptor ──────────────────────────────────────────────────

test('viene encendido, se puede apagar y guardar otra preferencia no lo vuelve a encender', () => {
  assert.strictEqual(avisos.leerPreferencias({}).seguimiento_automatico, true);

  const apagado = { webhook_url: avisos.serializarPreferencias({ whatsapp: '960912186', seguimiento_automatico: false }) };
  assert.strictEqual(avisos.leerPreferencias(apagado).seguimiento_automatico, false);

  // Lo que hace la pantalla de avisos al guardar: parte de lo guardado.
  const despues = { webhook_url: avisos.serializarPreferencias({ ...avisos.leerPreferencias(apagado), compartir_numero: false }) };
  assert.strictEqual(avisos.leerPreferencias(despues).seguimiento_automatico, false);
  assert.strictEqual(avisos.leerPreferencias(despues).whatsapp, '+51960912186');
});

test('la plantilla tiene las tres variables que el código le manda', () => {
  assert.deepStrictEqual(seg.TEXTO_DE_LA_PLANTILLA.match(/\{\{\d\}\}/g), ['{{1}}', '{{2}}', '{{3}}']);
});

test('nada de voseo en lo que el seguimiento le dice al modelo ni en su pantalla', () => {
  for (const archivo of ['server/services/seguimiento.js', 'server/routes/seguimiento.js', 'client/src/components/TabEmbudo.jsx']) {
    const encontradas = lineasConVoseo(fs.readFileSync(path.join(__dirname, '..', archivo), 'utf8'));
    assert.deepStrictEqual(encontradas, [],
      `voseo en ${archivo}: ${encontradas.map(e => `${e.linea}: ${e.texto.trim()}`).join(' | ')}`);
  }
});
