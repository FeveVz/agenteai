const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const cierre = require('../server/services/cierreDeVisitas');
const avisos = require('../server/services/avisos');
const { fechaHoyEnPeru } = require('../server/utils/fechas');
const { sinComentarios } = require('./ayudas/fuente');
const { lineasConVoseo } = require('./ayudas/voseo');

// ═══════════════════════════════════════════════════════════════════
//  Por qué las visitas se cierran por WhatsApp
//
//  Medido el 2 de diciembre: siete visitas agendadas desde setiembre, seis ya
//  pasadas, y las siete seguían como "confirmada". Los resúmenes le pedían a
//  la dueña entrar al panel a marcarlas y no pasó nunca. Sin eso no se sabe
//  cuál se hizo, cuál fue un plantón ni cuál terminó en venta.
//
//  Ahora contesta el mismo mensaje que le pregunta: "10 fue", "no vino",
//  "6 separó". Lo que se prueba acá es sobre todo lo que NO debe cerrar nada.
// ═══════════════════════════════════════════════════════════════════

// Miércoles 2 de diciembre, 18:30 en Ica: la hora del cierre de la tarde.
const AHORA = '2026-12-02T18:30';
const HOY = '2026-12-02';

const visita = (id, nombre, fecha, extra = {}) => ({
  id, nombre_cliente: nombre, proyecto_interes: 'Urbanización Torres de Parcona',
  fecha_visita: fecha, estado: 'confirmada', notas: null, numero_telefono: `+5199900${String(id).padStart(4, '0')}`,
  ...extra,
});

// Nombres inventados; las fechas y los estados imitan lo que había en la base.
const VISITAS = [
  visita(10, 'Rosa Quispe Huamán', '2026-11-29T19:30:00'),
  visita(6, 'Jorge Ramos', '2026-11-10T16:00:00'),
  visita(5, 'Carmen flores', '2026-11-05T17:00:00', { notas: '4' }),
  visita(3, 'Milagros Antón Yalle', '2026-10-10T16:00:00', { proyecto_interes: 'Condominio Viñedos de Parcona' }),
  // Más de 60 días: ya no se pregunta por ella, pero con el número se puede cerrar.
  visita(2, 'Fredy Tapia', '2026-09-26T10:30:00'),
  // Todavía no pasó.
  visita(9, 'Efraín Huamaní', '2026-12-29T11:00:00', { notas: '2 personas · Celular de contacto: 999888777' }),
];

const leer = (texto, visitas = VISITAS) => cierre.interpretarCierre(texto, visitas, AHORA);
const resumen = (leido) => leido.ordenes.map(o => `${o.visita.id}:${o.resultado}`).join(' ');

test('un 👍, un saludo o una queja no cierran ninguna visita', () => {
  for (const texto of [
    '👍',
    'hola',
    'ok gracias',
    // Empieza igual que un plantón y no lo es.
    'No llegó el resumen de ayer',
    // El 10 es una hora, no la visita 10.
    'a las 10 fue la reunión con el banco',
    'Hola, ayer no fue nadie?',
    'el cliente del lote 6 no vino a pagar',
    'Fue un buen día',
  ]) {
    assert.strictEqual(leer(texto), null, texto);
  }
});

test('con el número se cierra, dicho como lo diría ella', () => {
  const casos = {
    '10 fue': '10:fue',
    '10 sí fue': '10:fue',
    'la 10 no vino': '10:no_fue',
    '10 no fue': '10:no_fue',
    '10 no asistió': '10:no_fue',
    '6 faltó': '6:no_fue',
    '#6: separó': '6:venta',
    '6 compró': '6:venta',
    'Hola, la 10 sí fue': '10:fue',
    'Ok. 10 fue': '10:fue',
    '10 FUE': '10:fue',
    'visita 3 no llegó': '3:no_fue',
  };
  for (const [texto, esperado] of Object.entries(casos)) {
    const leido = leer(texto);
    assert.ok(leido, texto);
    assert.strictEqual(resumen(leido), esperado, texto);
  }
});

test('varias en un mensaje, cada una con lo que contó', () => {
  const leido = leer('10 fue, le gustó el lote 5 y vuelve el sábado; 6 no fue');
  assert.strictEqual(resumen(leido), '10:fue 6:no_fue');
  // El "lote 5" es parte de lo que contó, no la visita 5.
  assert.strictEqual(leido.ordenes[0].comentario, 'le gustó el lote 5 y vuelve el sábado');
  assert.strictEqual(leido.ordenes[1].comentario, '');

  assert.strictEqual(resumen(leer('10 fue y 6 no fue')), '10:fue 6:no_fue');
  assert.strictEqual(resumen(leer('10 fue\n6 no vino\n5 separó')), '10:fue 6:no_fue 5:venta');
});

test('si fue y además separó, queda como venta', () => {
  const leido = leer('10 fue y separó el lote 12 con S/1,000');
  assert.strictEqual(resumen(leido), '10:venta');
  assert.strictEqual(leido.ordenes[0].comentario, 'separó el lote 12 con S/1,000');

  // Decir que NO separó no es una venta... pero tampoco se adivina: queda
  // como que fue, con sus palabras guardadas.
  const sinVenta = leer('10 fue, lo va a pensar');
  assert.strictEqual(resumen(sinVenta), '10:fue');
  assert.strictEqual(sinVenta.ordenes[0].comentario, 'lo va a pensar');
});

test('también por el nombre, si no hay dos iguales', () => {
  assert.strictEqual(resumen(leer('Rosa sí fue')), '10:fue');
  assert.strictEqual(resumen(leer('Jorge Ramos no vino')), '6:no_fue');
  // En el orden en que las nombró.
  assert.strictEqual(resumen(leer('Carmen fue y Jorge no fue')), '5:fue 6:no_fue');

  // Con dos Rosas sin cerrar no se elige una: se pregunta.
  const dosRosas = VISITAS.concat([visita(11, 'Rosa Mendoza', '2026-12-01T10:00:00')]);
  const leido = leer('Rosa fue', dosRosas);
  assert.deepStrictEqual(leido.ordenes, []);
  assert.deepStrictEqual(leido.repetidos, ['rosa']);
});

test('sin decir cuál, solo vale un mensaje mínimo y una sola visita abierta', () => {
  const una = [visita(10, 'Rosa Quispe Huamán', '2026-12-02T16:00:00')];

  assert.strictEqual(resumen(leer('fue', una)), '10:fue');
  assert.strictEqual(resumen(leer('Sí fue 👍', una)), '10:fue');
  assert.strictEqual(resumen(leer('No vino', una)), '10:no_fue');
  assert.strictEqual(resumen(leer('separó', una)), '10:venta');

  // Con varias abiertas no se adivina.
  const varias = leer('no fue');
  assert.deepStrictEqual(varias.ordenes, []);
  assert.strictEqual(varias.faltaCual, true);

  // Sin ninguna abierta, "fue" es una palabra cualquiera.
  assert.strictEqual(leer('fue', [visita(9, 'Efraín Huamaní', '2026-12-29T11:00:00')]), null);

  // Y una frase larga sin número no cierra nada aunque haya una sola.
  assert.strictEqual(leer('no llegó el aviso de la visita de ayer', una), null);
});

test('una visita que todavía no pasó no se puede cerrar', () => {
  const leido = leer('9 fue');
  assert.deepStrictEqual(leido.ordenes, []);
  assert.deepStrictEqual(leido.desconocidas, [9]);

  const inexistente = leer('77 no fue');
  assert.deepStrictEqual(inexistente.desconocidas, [77]);

  // Una de hoy a las 19:00 todavía no pasó a las 18:30.
  const deHoy = [visita(12, 'Ana Ríos', '2026-12-02T19:00:00')];
  assert.strictEqual(cierre.estaSinCerrar(deHoy[0], AHORA), false);
  assert.strictEqual(cierre.estaSinCerrar(deHoy[0], '2026-12-02T19:01'), true);
});

test('con el número se corrige una que quedó mal anotada', () => {
  const yaCerrada = [visita(10, 'Rosa Quispe Huamán', '2026-11-29T19:30:00', {
    estado: 'completada', notas: '2 personas · Celular de contacto: 999888777 · Resultado: fue a la visita',
  })];

  const leido = leer('10 no fue', yaCerrada);
  assert.strictEqual(resumen(leido), '10:no_fue');

  // El resultado nuevo reemplaza al anterior y lo demás de las notas sigue.
  const notas = cierre.notasConResultado(yaCerrada[0].notas, 'no_fue', 'avisó que estaba de viaje');
  assert.strictEqual(notas, '2 personas · Celular de contacto: 999888777 · Resultado: no asistió — avisó que estaba de viaje');
  // El celular que dejó al agendar se sigue pudiendo leer.
  assert.strictEqual(avisos.enlaceWhatsApp('PE.123456789012345', notas), 'https://wa.me/51999888777');

  assert.strictEqual(cierre.notasConResultado(null, 'fue', ''), 'Resultado: fue a la visita');
});

test('cómo terminó una visita se lee de lo que quedó guardado', () => {
  const con = (estado, notas) => cierre.resultadoDe({ estado, notas });

  assert.strictEqual(con('confirmada', null), null);
  assert.strictEqual(con('completada', null), 'fue');
  assert.strictEqual(con('completada', cierre.notasConResultado('2 personas', 'fue', '')), 'fue');
  assert.strictEqual(con('completada', cierre.notasConResultado('', 'venta', 'lote 12')), 'venta');
  assert.strictEqual(con('cancelada', cierre.notasConResultado('', 'no_fue', '')), 'no_fue');
  // Una cancelación avisada no es un plantón.
  assert.strictEqual(con('cancelada', 'Llamó para cancelar'), null);

  // Los estados que se guardan son los que la tabla acepta.
  const admitidos = ['pendiente', 'confirmada', 'cancelada', 'completada'];
  for (const r of Object.values(cierre.RESULTADOS)) assert.ok(admitidos.includes(r.estado));
});

test('el resumen le dice qué contestar, con los números de verdad', () => {
  const abiertas = cierre.sinCerrarParaPreguntar(VISITAS, AHORA);
  // La más reciente primero; ni la futura ni la de hace más de 60 días.
  assert.deepStrictEqual(abiertas.map(v => v.id), [10, 6, 5, 3]);

  const bloque = cierre.bloqueSinCerrar(abiertas, { hoy: HOY });
  assert.match(bloque, /\*Visitas sin cerrar \(4\)\*/);
  assert.match(bloque, /\*10\* · Rosa Quispe Huamán — Torres de Parcona \(dom 29\/11\)/);
  assert.match(bloque, /\*3\* · Milagros Antón Yalle — Viñedos de Parcona \(sáb 10\/10\)/);
  // El ejemplo usa números que ella tiene delante.
  assert.match(bloque, /\*10 fue\*, \*10 no fue\* o \*10 separó\*/);
  assert.match(bloque, /\*10 fue, 6 no fue\*/);

  // En la mañana va corta.
  const corta = cierre.bloqueSinCerrar(abiertas, { maximo: 3, hoy: HOY });
  assert.doesNotMatch(corta, /Milagros/);
  assert.match(corta, /…y 1 más\./);

  // Con una sola no hace falta número.
  const una = cierre.bloqueSinCerrar([visita(12, 'Ana Ríos', '2026-12-02T16:00:00')], { hoy: HOY });
  assert.match(una, /¿Cómo te fue con Ana Ríos\?/);
  assert.match(una, /hoy a las 16:00 en Torres de Parcona/);
  assert.match(una, /Respóndeme \*fue\*, \*no fue\* o \*separó\*/);

  assert.strictEqual(cierre.bloqueSinCerrar([], { hoy: HOY }), '');
});

// ── De punta a punta, contra una base de mentira ────────────────────

function baseDeVisitas(visitas, { fallaAlGuardar = false } = {}) {
  const cambios = [];
  return {
    cambios,
    from(tabla) {
      assert.strictEqual(tabla, 'visitas');
      let cambio = null;
      const cadena = {
        select() { return cadena; },
        gte() { return cadena; },
        lte() { return cadena; },
        order() { return cadena; },
        update(valores) { cambio = { valores }; return cadena; },
        eq(columna, valor) {
          if (cambio) { cambio.id = valor; cambios.push(cambio); }
          return cadena;
        },
        then(cumple, falla) {
          const respuesta = cambio
            ? { data: null, error: fallaAlGuardar ? { message: 'sin conexión' } : null }
            : { data: visitas, error: null };
          return Promise.resolve(respuesta).then(cumple, falla);
        },
      };
      return cadena;
    },
  };
}

/** Una fecha de visita de hace `dias` días, en la hora de Ica. */
function hace(dias, hora = '10:00') {
  const fecha = new Date(new Date(`${fechaHoyEnPeru()}T12:00:00Z`).getTime() - dias * 86400000).toISOString().slice(0, 10);
  return `${fecha}T${hora}:00`;
}

test('lo que contesta queda guardado y se le confirma', async () => {
  const base = baseDeVisitas([
    visita(10, 'Rosa Quispe Huamán', hace(3)),
    visita(6, 'Jorge Ramos', hace(20), { notas: '2 personas' }),
    visita(5, 'Carmen flores', hace(25)),
  ]);

  const texto = await cierre.atenderCierre(base, '10 fue, quiere el lote de la esquina. 6 no fue');

  assert.deepStrictEqual(base.cambios, [
    { id: 10, valores: { estado: 'completada', notas: 'Resultado: fue a la visita — quiere el lote de la esquina' } },
    { id: 6, valores: { estado: 'cancelada', notas: '2 personas · Resultado: no asistió' } },
  ]);

  assert.match(texto, /Anotado ✅/);
  assert.match(texto, /Rosa Quispe Huamán \(Torres de Parcona\): \*fue a la visita\*/);
  assert.match(texto, /Jorge Ramos \(Torres de Parcona\): \*no asistió\*/);
  // Le recuerda la que falta, y cómo corregir.
  assert.match(texto, /¿Cómo te fue con Carmen flores\?/);
  assert.match(texto, /\*10 no fue\*/);
});

test('un mensaje cualquiera no toca la base ni cambia la respuesta de siempre', async () => {
  const base = baseDeVisitas([visita(10, 'Rosa Quispe Huamán', hace(3))]);

  assert.strictEqual(await cierre.atenderCierre(base, '👍'), null);
  assert.strictEqual(await cierre.atenderCierre(base, 'hola'), null);
  assert.strictEqual(await cierre.atenderCierre(base, ''), null);
  assert.strictEqual(await cierre.atenderCierre(base, 'No llegó el resumen de ayer'), null);
  assert.deepStrictEqual(base.cambios, []);
});

test('si no se pudo guardar, no le dice que quedó anotado', async () => {
  const base = baseDeVisitas([visita(10, 'Rosa Quispe Huamán', hace(3))], { fallaAlGuardar: true });
  const texto = await cierre.atenderCierre(base, '10 fue');

  assert.doesNotMatch(texto, /Anotado/);
  assert.match(texto, /No pude guardar la de Rosa Quispe Huamán/);
  // Y la sigue mostrando como pendiente.
  assert.match(texto, /¿Cómo te fue con Rosa Quispe Huamán\?/);
});

test('cuando no se entiende cuál, pregunta en vez de adivinar', async () => {
  const base = baseDeVisitas([
    visita(10, 'Rosa Quispe Huamán', hace(3)),
    visita(6, 'Jorge Ramos', hace(20)),
  ]);

  const sinNumero = await cierre.atenderCierre(base, 'no fue');
  assert.match(sinNumero, /¿De cuál\?/);
  assert.match(sinNumero, /\*10\* · Rosa Quispe Huamán/);

  const numeroMalo = await cierre.atenderCierre(base, '99 fue');
  assert.match(numeroMalo, /No encontré ninguna visita con el número 99/);

  assert.deepStrictEqual(base.cambios, []);
});

// ── Que esté conectado ──────────────────────────────────────────────

test('los resúmenes ya no mandan a marcar la visita al panel', () => {
  const leerFuente = (ruta) => sinComentarios(fs.readFileSync(path.join(__dirname, '..', ruta), 'utf8'));

  const fuenteAvisos = leerFuente('server/services/avisos.js');
  assert.doesNotMatch(fuenteAvisos, /Márcala en el panel/);
  assert.match(fuenteAvisos, /bloqueSinCerrar\(sinCerrar/);
  // La respuesta a su mensaje mira primero si está cerrando una visita.
  assert.match(fuenteAvisos, /atenderCierre\(supabase, texto\)/);

  // Y el webhook le pasa lo que escribió.
  assert.match(leerFuente('server/routes/webhook.js'), /respuestaParaLaDuena\(supabase, textoInicial\)/);
});

test('el reporte en Excel lee cómo terminó cada visita', () => {
  const reporte = sinComentarios(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'reporte-contactos.mjs'), 'utf8'));
  // Antes comparaba contra dos estados que la tabla no tiene.
  assert.doesNotMatch(reporte, /'realizada'/);
  assert.match(reporte, /resultadoDe\(/);
  for (const caso of ['fue_a_la_visita', 'no_asistio', 'ya_compraron']) assert.match(reporte, new RegExp(caso));
});

test('nada de voseo en el cierre de visitas', () => {
  const archivo = 'server/services/cierreDeVisitas.js';
  const encontradas = lineasConVoseo(fs.readFileSync(path.join(__dirname, '..', archivo), 'utf8'));
  assert.deepStrictEqual(encontradas, [],
    `voseo en ${archivo}: ${encontradas.map(e => `${e.linea}: ${e.texto.trim()}`).join(' | ')}`);
});
