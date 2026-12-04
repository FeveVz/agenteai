const test = require('node:test');
const assert = require('node:assert');

const { componerNotas } = require('../server/routes/agenda');
const { separarRecojo, construirHtml } = require('../server/services/email');
const { proyectoDeInteres, mensajeSugerido, esAlcanzable } = require('../server/routes/embudo');
const { seDespidio, clienteCierra, instruccionSegunHistorial } = require('../server/utils/conversacion');

// ═══════════════════════════════════════════════════════════════════
//  La logística de la visita
//
//  Gean Romano pidió por chat que lo recojan desde Tinguiña, el agente
//  contestó "coordinaremos", y su visita quedó con las notas en null: el día
//  de la visita nadie sabía dónde pasar por él. Y de las cinco visitas que
//  había, dos tenían por nota literalmente "2" y "4" — la gente contestaba la
//  primera mitad del marcador "cuántas personas van, si necesitas movilidad".
// ═══════════════════════════════════════════════════════════════════

test('el punto de recojo queda escrito en la visita', () => {
  assert.strictEqual(
    componerNotas({ personas: '2', punto_recojo: 'Tinguiña', notas: '' }),
    '2 personas · RECOGER EN: Tinguiña',
  );
});

test('una persona sola no se escribe en plural', () => {
  assert.strictEqual(componerNotas({ personas: 1 }), '1 persona');
});

test('un número suelto ya no queda como nota', () => {
  // Esto es exactamente lo que había en la base: notas que dicen "2" y "4".
  assert.strictEqual(componerNotas({ notas: '2' }), null);
  assert.strictEqual(componerNotas({}), null);
});

test('lo que el cliente escribe libre se conserva', () => {
  assert.strictEqual(
    componerNotas({ personas: 3, notas: 'vamos con mi esposa y mi hijo' }),
    '3 personas · vamos con mi esposa y mi hijo',
  );
});

test('no se guarda una cantidad de personas absurda', () => {
  assert.strictEqual(componerNotas({ personas: 400 }), null);
  assert.strictEqual(componerNotas({ personas: 'muchas' }), null);
});

test('el correo muestra la movilidad aparte y resaltada', () => {
  const { recojo, resto } = separarRecojo('2 personas · RECOGER EN: Tinguiña · vamos temprano');
  assert.strictEqual(recojo, 'Tinguiña');
  assert.strictEqual(resto, '2 personas · vamos temprano');

  const html = construirHtml({
    nombre: 'Gean Romano', telefono: '+51922379729', proyecto: 'Torres de Parcona',
    fechaLegible: 'martes 10 a las 16:00', notas: 'RECOGER EN: Tinguiña',
    origen: 'chat', empresa: 'Pamela Barrios',
  });
  assert.match(html, /Movilidad/);
  assert.match(html, /Recoger en Tingui/);
});

test('sin movilidad el correo no inventa la fila', () => {
  assert.deepStrictEqual(separarRecojo('2 personas'), { recojo: null, resto: '2 personas' });
  assert.deepStrictEqual(separarRecojo(null), { recojo: null, resto: null });
});

// ═══════════════════════════════════════════════════════════════════
//  El embudo y los leads fríos
// ═══════════════════════════════════════════════════════════════════

const PROYECTOS = [
  'Urbanización Torres de Parcona',
  'Condominio Hacienda Chacarilla',
  'Condominio Campestre Pecano Real',
  'Condominio Campestre Trébol Club',
  'Condominio Viñedos de Parcona',
];

test('dos proyectos que comparten una palabra no se confunden', () => {
  // "Parcona" lo llevan Torres y Viñedos: quedarse con la última palabra larga
  // le atribuía a Viñedos los compradores de Torres. Pasó con un contacto real.
  const torres = proyectoDeInteres(
    [{ remitente: 'usuario', contenido_mensaje: 'Quiero información de las Torres de Parcona' }],
    PROYECTOS,
  );
  assert.strictEqual(torres, 'Urbanización Torres de Parcona');

  const vinedos = proyectoDeInteres(
    [{ remitente: 'usuario', contenido_mensaje: 'me interesa Viñedos de Parcona' }],
    PROYECTOS,
  );
  assert.strictEqual(vinedos, 'Condominio Viñedos de Parcona');
});

test('el proyecto sale de lo que dijo el comprador, no el agente', () => {
  // El agente nombra proyectos al ofrecer alternativas, y eso ensuciaría el dato.
  const hallado = proyectoDeInteres([
    { remitente: 'usuario', contenido_mensaje: 'hola, cuánto cuesta' },
    { remitente: 'asistente', contenido_mensaje: 'Te puedo ofrecer Hacienda Chacarilla o Pecano Real' },
  ], PROYECTOS);
  assert.strictEqual(hallado, null);
});

test('escribe sin tildes, como la gente en WhatsApp', () => {
  assert.strictEqual(
    proyectoDeInteres([{ remitente: 'usuario', contenido_mensaje: 'info de hacienda chacarilla' }], PROYECTOS),
    'Condominio Hacienda Chacarilla',
  );
});

test('el mensaje para retomar nombra el proyecto y el tiempo', () => {
  const conProyecto = mensajeSugerido('Camila', 'Urbanización Torres de Parcona', 9);
  assert.match(conProyecto, /soy Camila/);
  assert.match(conProyecto, /Torres de Parcona/);
  assert.match(conProyecto, /hace 9 días/);
  // Minúscula después de la coma: "Hola, Soy Camila" se leía como un robot.
  assert.doesNotMatch(conProyecto, /Hola, Soy/);

  assert.match(mensajeSugerido('Camila', null, 1), /ayer/);
});

test('sin número no se ofrece escribirle primero', () => {
  // 1 de cada 13 contactos llega con la identidad de Meta en vez del teléfono.
  assert.ok(esAlcanzable('+51993841746'));
  assert.ok(esAlcanzable('993841746'));
  assert.ok(!esAlcanzable('PE.981400590890326'));
  assert.ok(!esAlcanzable(''));
});

// ═══════════════════════════════════════════════════════════════════
//  Los detectores que contaban de más
// ═══════════════════════════════════════════════════════════════════

test('una frase de cortesía no es una despedida', () => {
  // La primera versión contaba "no dudes en escribirme" y "estaré aquí para
  // ayudarte" como despedidas, y esas frases viven dentro de respuestas
  // buenas: de 12 "despedidas" marcadas en noviembre, la mitad estaban bien.
  assert.ok(!seDespidio('Si tienes más preguntas, no dudes en escribirme. Estoy aquí para ayudarte.'));
  assert.ok(!seDespidio('¡Perfecto! Coordinaremos para que te recojan desde Tinguiña.'));
  assert.ok(seDespidio('¡Hasta luego! Que tengas un excelente día'));
  assert.ok(seDespidio('¡Cuídate mucho!'));
});

test('si el comprador cierra, despedirse está bien', () => {
  for (const cierre of ['A ok gracias', 'Ok gracias x su tiempo', 'Listo', 'gracias', 'Ok']) {
    assert.ok(clienteCierra(cierre), `no lo tomó como cierre: ${cierre}`);
  }
  // Una pregunta no cierra nada, aunque empiece agradeciendo.
  assert.ok(!clienteCierra('Gracias, y cuánto cuesta?'));
  assert.ok(!clienteCierra('Ok pero dónde queda'));
  assert.ok(!clienteCierra('gracias ahora dime cuánto sale el metro cuadrado'));
});

test('la prohibición de despedirse respeta al que ya se despidió', () => {
  const historial = [
    { remitente: 'usuario', contenido_mensaje: 'info' },
    { remitente: 'asistente', contenido_mensaje: '¡Hasta luego! Que tengas un buen día' },
  ];
  assert.doesNotMatch(instruccionSegunHistorial(historial, 'Ok gracias'), /PROHIBIDO despedirte/);
  assert.match(instruccionSegunHistorial(historial, 'y el precio?'), /PROHIBIDO despedirte/);
});

// ═══════════════════════════════════════════════════════════════════
//  Correcciones que se contradicen
//
//  Pasó en producción y estaba costando ventas: la corrección 1 decía
//  "actualmente no trabajo con proyectos en modalidad Techo Propio" y la 9
//  decía "en Torres de Parcona se puede acceder a bonos como Techo Propio".
//  Al prompt solo entran las 6 más nuevas, así que viajaba la 9 y el agente
//  le ofrecía a compradores reales un bono que la inmobiliaria no maneja.
// ═══════════════════════════════════════════════════════════════════

const { buscarContradicciones } = require('../server/services/aprendizaje');

test('detecta dos correcciones opuestas sobre el mismo tema', () => {
  const choques = buscarContradicciones([
    { id: 1, debio_decir: 'Actualmente no trabajo con proyectos en modalidad Techo Propio, podemos trabajar con el bono Mi Vivienda con casa en Chacarilla' },
    { id: 9, debio_decir: 'En la Urbanización Torres de Parcona, se puede acceder a bonos como Techo Propio o Mi Vivienda.' },
  ]);

  const techo = choques.find(c => c.tema === 'techo propio');
  assert.ok(techo, 'no vio el choque de Techo Propio');
  assert.deepStrictEqual(techo.ids.sort(), [1, 9]);
});

test('no marca como choque lo que en realidad coincide', () => {
  // Las dos de arriba dicen lo MISMO sobre Mi Vivienda: que sí lo manejan. La
  // primera versión las marcaba porque buscaba el "no" en todo el texto, y el
  // "no trabajo" era del otro tema.
  const choques = buscarContradicciones([
    { id: 1, debio_decir: 'Actualmente no trabajo con proyectos en modalidad Techo Propio, podemos trabajar con el bono Mi Vivienda con casa en Chacarilla' },
    { id: 9, debio_decir: 'En la Urbanización Torres de Parcona, se puede acceder a bonos como Techo Propio o Mi Vivienda.' },
  ]);
  assert.ok(!choques.some(c => c.tema === 'bono Mi Vivienda'), 'marcó Mi Vivienda, donde las dos coinciden');

  // Y estas dos dicen lo mismo sobre la etapa, con un "no contamos" de más.
  const etapas = buscarContradicciones([
    { id: 2, debio_decir: 'Los lotes están en la tercera etapa, la primera y segunda ya están entregadas y no contamos con lotes en esas dos etapas' },
    { id: 7, debio_decir: 'Los lotes quedan en la tercera y última etapa de la Urbanización Torres de Parcona' },
  ]);
  assert.deepStrictEqual(etapas, []);
});

test('una sola corrección sobre un tema no es un choque', () => {
  assert.deepStrictEqual(
    buscarContradicciones([{ id: 1, debio_decir: 'No trabajamos con Techo Propio' }]),
    [],
  );
});

// ═══════════════════════════════════════════════════════════════════
//  Correcciones con los campos al revés
//
//  La corrección 9 de Pamela tiene en "dijo" la frase con el "no" y en
//  "debió decir" la misma frase sin él, mientras su propia nota dice "decir
//  que no se puede". Los campos quedaron cruzados y el agente aprendió lo
//  contrario: el 27 de noviembre le ofreció Techo Propio a un comprador real,
//  un bono que la inmobiliaria no maneja. Siete modelos distintos, de gpt-4o
//  a gpt-5.6, repitieron el mismo error: era el dato, no el modelo.
// ═══════════════════════════════════════════════════════════════════

const { pareceInvertida } = require('../server/services/aprendizaje');

test('detecta la corrección que enseña lo contrario', () => {
  assert.ok(pareceInvertida(
    'En la Urbanización Torres de Parcona, no se puede acceder a bonos como Techo Propio o Mi Vivienda.',
    'En la Urbanización Torres de Parcona, se puede acceder a bonos como Techo Propio o Mi Vivienda.',
  ));
  // Y al revés también: el "no" puede estar de cualquier lado.
  assert.ok(pareceInvertida('la inicial es del 50%', 'la inicial no es del 50%'));
});

test('no marca una corrección legítima', () => {
  // Estas dicen cosas distintas de verdad, no son la misma frase negada.
  assert.ok(!pareceInvertida(
    'Lamentablemente no tengo esa información sobre Techo Propio',
    'Actualmente no trabajo con Techo Propio, podemos trabajar con el bono Mi Vivienda',
  ));
  assert.ok(!pareceInvertida('los lotes están en entrega inmediata', 'los lotes están en la tercera etapa'));
  assert.ok(!pareceInvertida('la inicial es del 1%', 'la inicial depende de cada proyecto'));
  assert.ok(!pareceInvertida('', ''));
  assert.ok(!pareceInvertida('igual', 'igual'));
});

test('la nota dice qué quiso: con ella se sabe si los campos están al revés', () => {
  const conNo = 'En la Urbanización Torres de Parcona, no se puede acceder a bonos como Techo Propio o Mi Vivienda.';
  const sinNo = 'En la Urbanización Torres de Parcona, se puede acceder a bonos como Techo Propio o Mi Vivienda.';
  const nota = 'decir que no se puede';

  // Como estaba la 9 hasta el 4 de diciembre: al revés de su nota.
  assert.ok(pareceInvertida(conNo, sinNo, nota));
  // Como quedó después de darla vuelta: ya no se marca.
  assert.ok(!pareceInvertida(sinNo, conNo, nota));

  // Una corrección legítima con la misma forma, en el otro sentido.
  assert.ok(!pareceInvertida('no hay lotes en esquina', 'hay lotes en esquina', 'sí quedan lotes en esquina'));
  assert.ok(pareceInvertida('hay lotes en esquina', 'no hay lotes en esquina', 'sí quedan lotes en esquina'));
});

const NOMBRES_DEL_CATALOGO = [
  'Condominio Hacienda Chacarilla', 'Urbanización Torres de Parcona', 'Condominio Campestre Trébol Club',
  'Condominio Campestre Pecano Real', 'Condominio Viñedos de Parcona',
];
// Las dos como quedaron en la base el 4 de diciembre.
const UNO = 'Actualmente no trabajo con proyectos en modalidad Techo Propio , podemos trabajar con el bono Mi Vivienda con casa en Condominio Hacienda Chacarilla y Condominio Pecano Real';
const NUEVE = 'En la Urbanización Torres de Parcona, no se puede acceder a bonos como Techo Propio o Mi Vivienda.';

test('"no se puede" también cuenta como que niega el tema', () => {
  const choques = buscarContradicciones([{ id: 1, debio_decir: UNO }, { id: 9, debio_decir: NUEVE }], NOMBRES_DEL_CATALOGO);
  // En Techo Propio las dos dicen que no.
  assert.ok(!choques.some(c => c.tema === 'techo propio'));

  // Y si una dice que sí, el choque se sigue viendo, también con proyectos.
  const conSi = buscarContradicciones([
    { id: 1, debio_decir: UNO },
    { id: 9, debio_decir: 'En la Urbanización Torres de Parcona, se puede acceder a bonos como Techo Propio.' },
  ], NOMBRES_DEL_CATALOGO);
  assert.deepStrictEqual(conSi.map(c => c.ids), [[1, 9]]);
});

test('Mi Vivienda sí en Chacarilla y no en Torres de Parcona no es un choque', () => {
  const choques = buscarContradicciones([{ id: 1, debio_decir: UNO }, { id: 9, debio_decir: NUEVE }], NOMBRES_DEL_CATALOGO);
  assert.deepStrictEqual(choques, []);

  // Pero sí lo es si las dos hablan del mismo proyecto...
  const mismo = buscarContradicciones([
    { id: 1, debio_decir: UNO },
    { id: 10, debio_decir: 'En Hacienda Chacarilla no se puede usar el bono Mi Vivienda.' },
  ], NOMBRES_DEL_CATALOGO);
  assert.deepStrictEqual(mismo.map(c => [c.tema, c.ids]), [['bono Mi Vivienda', [10, 1]]]);

  // ...o si una lo dice en general.
  const general = buscarContradicciones([
    { id: 1, debio_decir: UNO },
    { id: 11, debio_decir: 'No trabajamos con el bono Mi Vivienda.' },
  ], NOMBRES_DEL_CATALOGO);
  assert.deepStrictEqual(general.map(c => [c.tema, c.ids]), [['bono Mi Vivienda', [11, 1]]]);
});

// ═══════════════════════════════════════════════════════════════════
//  Una sola regla para qué turno se puede ofrecer
//
//  El 30 de noviembre el agente le ofreció a un comprador las 08:00, 08:30,
//  09:00, 09:30, 10:00 y 10:30 cuando en Ica eran las 10:48 — el comprador
//  tuvo que contestarle "Son las 10:49 am". Después le prometió las 11:30 y
//  treinta segundos más tarde le dijo que "ya no está disponible", cuando esa
//  hora estaba perfectamente libre. La causa eran CUATRO márgenes distintos
//  para la misma pregunta: consultar_disponibilidad no filtraba nada,
//  proponer_horarios descontaba 120 minutos, la página pública 60 y la
//  reserva 0.
// ═══════════════════════════════════════════════════════════════════

const {
  horariosOfrecibles, MARGEN_MINUTOS, resolverHorario: resolver,
  fechaHoyEnPeru, minutosDelDiaEnPeru, generarHorariosDelDia,
} = require('../server/utils/fechas');
const { revisarFechaDeVisita: revisar } = require('../server/services/openai');

const HORARIO_LARGO = resolver({
  hora_apertura: 8, hora_cierre: 20, minutos_por_slot: 30, dias_atencion: '0,1,2,3,4,5,6',
});

test('hoy no se ofrece una hora que ya pasó', () => {
  const hoy = fechaHoyEnPeru();
  const ahora = minutosDelDiaEnPeru();
  for (const h of horariosOfrecibles(hoy, [], HORARIO_LARGO)) {
    const [hh, mm] = h.split(':').map(Number);
    assert.ok(hh * 60 + mm > ahora, `ofreció ${h} y ya pasó`);
  }
});

test('hoy se respeta la anticipación mínima', () => {
  const hoy = fechaHoyEnPeru();
  const ahora = minutosDelDiaEnPeru();
  for (const h of horariosOfrecibles(hoy, [], HORARIO_LARGO)) {
    const [hh, mm] = h.split(':').map(Number);
    assert.ok(hh * 60 + mm > ahora + MARGEN_MINUTOS, `ofreció ${h} sin el margen de ${MARGEN_MINUTOS} min`);
  }
});

test('mañana se ofrece el día completo', () => {
  const manana = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const libres = horariosOfrecibles(manana, [], HORARIO_LARGO);
  assert.ok(libres.includes('08:00'), 'recortó la mañana de un día que no es hoy');
});

test('todo lo que se ofrece se puede reservar', () => {
  // La regla que impide el "te agendo a las 11:30 / las 11:30 no están
  // disponibles": reservar nunca puede ser más estricto que ofrecer.
  const hoy = fechaHoyEnPeru();
  for (const h of horariosOfrecibles(hoy, [], HORARIO_LARGO).slice(0, 4)) {
    const problema = revisar(`${hoy}T${h}`, HORARIO_LARGO);
    assert.strictEqual(problema, null, `ofreció ${h} pero al reservar lo rechaza: ${problema && problema.mensaje}`);
  }
});

test('si el turno es inminente, el motivo no es que esté ocupado', () => {
  // Los turnos que todavía no pasaron pero que no se ofrecen por el margen.
  // Son los que el agente tiene que saber explicar: están libres, solo que
  // demasiado pronto. Decir "ya no está disponible" ahí es mentirle al
  // comprador, y es exactamente lo que pasó el 30 de noviembre.
  const hoy = fechaHoyEnPeru();
  const ahora = minutosDelDiaEnPeru();
  const ofrecidos = new Set(horariosOfrecibles(hoy, [], HORARIO_LARGO));

  const inminentes = generarHorariosDelDia(HORARIO_LARGO).filter((h) => {
    const [hh, mm] = h.split(':').map(Number);
    return hh * 60 + mm > ahora && !ofrecidos.has(h);
  });

  if (inminentes.length === 0) return;   // de noche no hay ninguno, nada que probar

  const problema = revisar(`${hoy}T${inminentes[0]}`, HORARIO_LARGO);
  if (problema) {
    assert.match(problema.mensaje, /NO le digas que el horario esta ocupado/);
  }
});
