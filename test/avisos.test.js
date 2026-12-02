const test = require('node:test');
const assert = require('node:assert');

const avisos = require('../server/services/avisos');
const { explicarRechazo } = require('../server/services/email');
const {
  pideUnaPersona, estaEnElLugar, buscaFueraDelCatalogo, esPropietario, instruccionSegunHistorial,
} = require('../server/utils/conversacion');
const { herramientaObligada } = require('../server/services/openai');
const { fechaHoyEnPeru } = require('../server/utils/fechas');

// ═══════════════════════════════════════════════════════════════════
//  Por qué existen los avisos
//
//  El 29 de noviembre una compradora agendó por chat una visita para esa
//  misma tarde, llegó al terreno a las 19:32 y escribió "ya estoy aquí en las
//  torres". Cinco minutos después: "¿la visita la tenía que hacer yo sola?".
//  La única alerta que existía era un correo, y Resend los rechazó todos
//  desde el primer día.
// ═══════════════════════════════════════════════════════════════════

/**
 * Una base de mentira, la mínima para ejercitar avisar(): guarda lo que se
 * inserta y contesta las dos consultas que hace (la ventana y la clave).
 */
function baseFalsa({ ultimoMensajeDeLaDuena = null } = {}) {
  const filas = [];

  function from() {
    const q = { filtros: {} };
    const cadena = {
      select() { return cadena; },
      eq(col, valor) { q.filtros[col] = valor; return cadena; },
      like(col, patron) { q.like = { col, patron }; return cadena; },
      order() { return cadena; },
      limit() { return cadena; },
      gte() { return cadena; },
      insert(fila) { filas.push(fila); return Promise.resolve({ error: null }); },
      then(cumple, falla) {
        let data = [];
        if (q.like) {
          // ¿Ya se avisó con esta clave?
          const buscada = q.like.patron.replace(/%/g, '');
          data = filas.filter(f => String(f.respuesta_ia || '').includes(buscada)).map((f, i) => ({ id: i + 1 }));
        } else if (q.filtros.remitente === 'usuario' && ultimoMensajeDeLaDuena) {
          data = [{ recibido_en: ultimoMensajeDeLaDuena }];
        }
        return Promise.resolve({ data, error: null }).then(cumple, falla);
      },
    };
    return cadena;
  }

  return { from, filas };
}

const CONFIG = {
  nombre_agencia: 'Pamela Barrios',
  email_alertas: '',
  webhook_url: avisos.serializarPreferencias({ whatsapp: '960 912 186' }),
};

test('el correo rechazado dice por qué, no solo un 403', () => {
  // Textual del log de producción del 30 de noviembre.
  const detalle = '{"message":"You can only send testing emails to your own email address (alguien@gmail.com). To send emails to other recipients, please verify a domain"}';
  assert.strictEqual(explicarRechazo(403, detalle), 'solo_entrega_a:alguien@gmail.com');
  assert.strictEqual(explicarRechazo(422, 'otra cosa'), 'http_422');

  const dicho = avisos.explicarResultado('correo', 'solo_entrega_a:alguien@gmail.com');
  assert.strictEqual(dicho.bien, false);
  assert.match(dicho.texto, /NO está llegando/);
  assert.match(dicho.texto, /alguien@gmail\.com/);
});

test('un aviso que no se pudo entregar queda escrito igual', async () => {
  // Lo que faltaba: la alerta de la visita salía, moría en el proveedor y no
  // quedaba rastro en ninguna parte.
  const base = baseFalsa();
  const r = await avisos.avisar('visita_nueva', { titulo: 'Nueva visita HOY', cuerpo: 'Leydi' }, CONFIG, { supabase: base });

  assert.strictEqual(r.entregado, false);
  assert.strictEqual(r.por_whatsapp, 'ventana_cerrada');
  assert.strictEqual(base.filas.length, 1, 'el aviso tiene que quedar guardado aunque no haya llegado');
  assert.strictEqual(base.filas[0].procesado, 0);
  assert.strictEqual(base.filas[0].tipo_mensaje, 'aviso');
  assert.strictEqual(base.filas[0].numero_telefono, avisos.CANAL_AVISOS);
});

test('el mismo aviso no sale dos veces', async () => {
  // El cliente que pide tres veces que lo llamen es UN aviso, no tres.
  const base = baseFalsa();
  const datos = { titulo: 'Pide que lo llames', cuerpo: '...', clave: 'necesita:+51999:2026-11-30' };

  await avisos.avisar('cliente_te_necesita', datos, CONFIG, { supabase: base });
  const segundo = await avisos.avisar('cliente_te_necesita', datos, CONFIG, { supabase: base });

  assert.strictEqual(segundo.repetido, true);
  assert.strictEqual(base.filas.length, 1);
});

test('lo que la dueña apagó no se manda, y lo urgente no se puede apagar', async () => {
  const apagado = {
    ...CONFIG,
    webhook_url: avisos.serializarPreferencias({ whatsapp: '960912186', activos: { resumen_diario: false, cliente_en_el_lugar: false } }),
  };

  const base = baseFalsa();
  const resumen = await avisos.avisar('resumen_diario', { titulo: 'r', cuerpo: 'c' }, apagado, { supabase: base });
  assert.strictEqual(resumen.apagado, true);
  assert.strictEqual(base.filas.length, 0);

  // Una persona parada en el terreno no depende de una preferencia.
  const urgente = await avisos.avisar('cliente_en_el_lugar', { titulo: 'YA ESTÁ EN EL LUGAR', cuerpo: 'c' }, apagado, { supabase: base });
  assert.notStrictEqual(urgente.apagado, true);
  assert.strictEqual(base.filas.length, 1);
});

test('fuera de las 24 horas no se intenta WhatsApp', async () => {
  // WhatsApp descarta el mensaje y Twilio igual contesta que lo aceptó: por
  // eso la ventana se calcula, no se le pregunta a nadie.
  const hace30Horas = new Date(Date.now() - 30 * 3600000).toISOString();
  const cerrada = await avisos.ventanaDeWhatsApp(baseFalsa({ ultimoMensajeDeLaDuena: hace30Horas }), '+51960912186');
  assert.strictEqual(cerrada.abierta, false);

  const haceUnaHora = new Date(Date.now() - 3600000).toISOString();
  const abierta = await avisos.ventanaDeWhatsApp(baseFalsa({ ultimoMensajeDeLaDuena: haceUnaHora }), '+51960912186');
  assert.strictEqual(abierta.abierta, true);

  assert.strictEqual((await avisos.ventanaDeWhatsApp(baseFalsa(), '')).abierta, false);
});

test('los números se reconocen como los escribe la gente', () => {
  assert.strictEqual(avisos.normalizarNumero('960 912 186'), '+51960912186');
  assert.strictEqual(avisos.normalizarNumero('+51 960912186'), '+51960912186');
  assert.strictEqual(avisos.normalizarNumero('whatsapp:+51960912186'), '+51960912186');
  assert.strictEqual(avisos.normalizarNumero('123'), '');
  assert.strictEqual(avisos.normalizarNumero(null), '');
});

test('la dueña se reconoce por su número, y solo ella', () => {
  assert.ok(avisos.esLaDuena('whatsapp:+51960912186', CONFIG));
  assert.ok(!avisos.esLaDuena('+51999999999', CONFIG));
  // Sin número configurado, nadie es la dueña: ni siquiera un número vacío.
  assert.ok(!avisos.esLaDuena('', { webhook_url: null }));
  assert.ok(!avisos.esLaDuena('+51960912186', { webhook_url: null }));
});

test('las preferencias sobreviven a lo que haya en la columna', () => {
  // Viven en una columna que antes era de otra cosa: puede traer cualquier texto.
  for (const basura of [null, '', 'https://un-webhook-viejo.com', '{roto', '[]']) {
    const p = avisos.leerPreferencias({ webhook_url: basura });
    assert.strictEqual(p.whatsapp, '');
    assert.strictEqual(p.activos.visita_nueva, true, 'lo que nadie apagó tiene que llegar');
  }
});

test('el aviso de visita trae lo que hace falta para no perderla', () => {
  const visita = {
    id: 7,
    nombre_cliente: 'Leydi Anyosa Molina',
    proyecto_interes: 'Urbanización Torres de Parcona',
    numero_telefono: '+51988834043',
    fecha_visita: `${fechaHoyEnPeru()}T23:30:00`,
    notas: '2 personas · RECOGER EN: Tinguiña',
  };
  const a = avisos.avisoDeVisita(visita, 'whatsapp', CONFIG);

  assert.match(a.titulo, /HOY a las 23:30/);
  assert.match(a.cuerpo, /Leydi Anyosa Molina/);
  assert.match(a.cuerpo, /MOVILIDAD: recoger en Tinguiña/);
  assert.match(a.cuerpo, /wa\.me\/51988834043/);
  assert.strictEqual(a.clave, 'visita:7');
});

test('al cliente sin teléfono se le saca el celular de las notas', () => {
  // 1 de cada 13 contactos llega con una identidad de Meta en vez del número.
  assert.strictEqual(
    avisos.enlaceWhatsApp('PE.1916187939551919', '2 personas · Celular de contacto: 932338501'),
    'https://wa.me/51932338501',
  );
  assert.strictEqual(avisos.enlaceWhatsApp('PE.1916187939551919', null), null);
});

// ═══════════════════════════════════════════════════════════════════
//  Cuándo hace falta una persona
//
//  Diez compradores pidieron hablar con alguien y la dueña se enteró de dos.
//  Todas las frases de abajo son textuales de producción.
// ═══════════════════════════════════════════════════════════════════

test('reconoce al que pide una persona, con sus palabras', () => {
  for (const frase of [
    'Me puedes brindar el WhatsApp de ella.',
    'Te puedo llamar?',
    'Me puedes llamar sin usar el WhatsApp',
    'Me puedes llamar',
    'Asesor',
    'No nada más lo importante es que ella me escriba ok',
    'Puede pasarme el número de la encargada para pagar',
  ]) {
    assert.ok(pideUnaPersona(frase), `no lo reconoció: ${frase}`);
  }
  assert.ok(pideUnaPersona('Quería comunicarme con Pamela', ['Pamela']));
});

test('una consulta normal no es pedir una persona', () => {
  for (const frase of [
    '¡Hola! Quiero más información de las Urbanización Torres de Parcona',
    'Quiero hablar de los precios',
    'cuanto cuesta el lote',
    'Es asesor en las torres de parcona',
    'Me puedes mandar fotos',
  ]) {
    assert.ok(!pideUnaPersona(frase, ['Pamela']), `lo tomó como pedido de persona: ${frase}`);
  }
});

test('quien pide una persona obliga a avisarle a la asesora', () => {
  // Con la herramienta disponible pero opcional, el modelo contestó de su
  // cabeza las diez veces: "no puedo realizar llamadas", "escríbele a su
  // correo", "un asesor te va a contactar".
  const instruccion = instruccionSegunHistorial([], 'Me puedes llamar', { nombres: ['Pamela'] });
  assert.deepStrictEqual(
    herramientaObligada(instruccion),
    { type: 'function', function: { name: 'avisar_a_la_asesora' } },
  );

  // Y manda sobre el cierre de la visita si pasan las dos cosas a la vez.
  const lasDos = instruccionSegunHistorial(
    [{ remitente: 'asistente', contenido_mensaje: '¿Agendamos una visita?' }],
    'Sí, pero que me llame la asesora',
  );
  assert.strictEqual(herramientaObligada(lasDos).function.name, 'avisar_a_la_asesora');

  assert.strictEqual(herramientaObligada(instruccionSegunHistorial([], 'cuánto cuesta')), 'auto');
});

test('sabe cuándo alguien ya llegó a la visita', () => {
  assert.strictEqual(estaEnElLugar('Buenas noches Ya estoy aquí en las torres'), 'seguro');
  assert.strictEqual(estaEnElLugar('ya estoy en la puerta'), 'seguro');
  assert.strictEqual(estaEnElLugar('llegué al terreno'), 'seguro');
  // Sin nombrar el lugar solo cuenta si tiene visita hoy, y eso lo decide quien llama.
  assert.strictEqual(estaEnElLugar('ya llegué'), 'quizas');
});

test('una alerta urgente no salta por una frase cualquiera', () => {
  // La primera versión se disparaba con "estoy interesado en el proyecto".
  for (const frase of [
    'estoy interesado en el proyecto',
    'estoy pensando en el lote',
    'No sé preocupe, estoy cerca',
    'estoy en mi casa',
    'quiero ir al terreno',
  ]) {
    assert.strictEqual(estaEnElLugar(frase), null, `disparó con: ${frase}`);
  }
});

test('lo que no está en el catálogo se deriva, no se despide', () => {
  // A uno que buscaba alquilar, el agente le dijo que solo vendía lotes. La
  // dueña le escribió al día siguiente pidiéndole nombre y presupuesto.
  assert.ok(buscaFueraDelCatalogo('Hola buenas tardes, quisiera saber el alquiler de un departamento con 2 cuartos'));
  assert.ok(buscaFueraDelCatalogo('Airbnb en ica'));
  assert.ok(buscaFueraDelCatalogo('Busco alquilar departamentos de 1 dormitorio por 3 meses'));
  assert.ok(!buscaFueraDelCatalogo('puedo construir un departamento en mi lote?'));
  assert.ok(!buscaFueraDelCatalogo('quiero un lote en Parcona'));

  assert.match(instruccionSegunHistorial([], 'Airbnb en ica'), /AVISAR A LA ASESORA/);
});

test('un propietario no es un comprador', () => {
  // Uno escribió por sus pagos y el agente le mandó las cuentas bancarias.
  assert.ok(esPropietario('Mire un favor soy propietario de un lote en las torres de parcona'));
  assert.ok(!esPropietario('quiero ser propietario'));
  assert.match(
    instruccionSegunHistorial([], 'soy propietario de un lote y quiero pagar'),
    /ya es propietaria/,
  );
});

// ═══════════════════════════════════════════════════════════════════
//  La cadena del "hola diario"
//
//  Sin plantilla aprobada, WhatsApp solo deja escribirle a la dueña durante
//  24 horas desde su último mensaje. Todo lo de abajo cuida que esa cadena no
//  se corte por un detalle.
// ═══════════════════════════════════════════════════════════════════

test('contestar el resumen enseguida no la deja sin el del día siguiente', async () => {
  // El caso ideal era justo el que fallaba: contesta el resumen de las 7:00 a
  // las 7:05, y el del día siguiente llega 23 h 55 min después de su mensaje.
  // Con el margen de media hora que había, ese resumen no salía.
  const hace23h55 = new Date(Date.now() - (23 * 60 + 55) * 60000).toISOString();
  const v = await avisos.ventanaDeWhatsApp(baseFalsa({ ultimoMensajeDeLaDuena: hace23h55 }), '+51960912186');
  assert.strictEqual(v.abierta, true);

  // Pasadas las 24 horas sí está cerrada: WhatsApp descartaría el mensaje.
  const hace24h01 = new Date(Date.now() - (24 * 60 + 1) * 60000).toISOString();
  const cerrada = await avisos.ventanaDeWhatsApp(baseFalsa({ ultimoMensajeDeLaDuena: hace24h01 }), '+51960912186');
  assert.strictEqual(cerrada.abierta, false);
});

test('la mañana y el cierre son dos avisos distintos del mismo día', async () => {
  // Si compartieran la clave, el de la tarde nunca saldría: el de la mañana
  // ya la habría usado.
  const fs = require('node:fs');
  const path = require('node:path');
  const fuente = fs.readFileSync(path.join(__dirname, '..', 'server', 'services', 'avisos.js'), 'utf8');
  assert.match(fuente, /esCierre \? 'cierre' : 'resumen'/);

  const vercel = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'vercel.json'), 'utf8'));
  const rutas = [...new Set((vercel.crons || []).map(c => c.path))].sort();
  // Solo estas dos: lo único que corre a su hora son los mensajes a la dueña.
  assert.deepStrictEqual(rutas, ['/api/cron/cierre', '/api/cron/diario']);
});

test('si el agente no puede contestar, la dueña se entera y sabe por qué', async () => {
  // 2 de diciembre: la cuenta de OpenAI se quedó sin saldo. El comprador que
  // escribe recibe una disculpa, y hasta ese día nadie más se enteraba.
  const sinSaldo = Object.assign(new Error('429 You have no credits remaining.'), {
    code: 'credit_balance_exhausted', type: 'insufficient_quota',
  });

  const base = baseFalsa();
  await avisos.avisarFallaDelAgente('whatsapp:+51999888777', sinSaldo, CONFIG, { supabase: base });

  assert.strictEqual(base.filas.length, 1);
  assert.match(base.filas[0].contenido_mensaje, /sin saldo/);
  assert.match(base.filas[0].contenido_mensaje, /wa\.me\/51999888777/);
  assert.strictEqual(JSON.parse(base.filas[0].respuesta_ia).tipo, 'agente_sin_respuesta');

  // Si el mismo cliente escribe cinco veces, es un aviso.
  const otra = await avisos.avisarFallaDelAgente('whatsapp:+51999888777', sinSaldo, CONFIG, { supabase: base });
  assert.strictEqual(otra.repetido, true);
  assert.strictEqual(base.filas.length, 1);

  // Una caída cualquiera no se anuncia como falta de saldo.
  const otraBase = baseFalsa();
  await avisos.avisarFallaDelAgente('whatsapp:+51911222333', new Error('timeout'), CONFIG, { supabase: otraBase });
  assert.doesNotMatch(otraBase.filas[0].contenido_mensaje, /sin saldo/);
  assert.match(otraBase.filas[0].contenido_mensaje, /pasajero/);

  // Y no se puede apagar: si el agente no contesta, la única que puede es ella.
  assert.strictEqual(avisos.TIPOS.agente_sin_respuesta.apagable, false);
});

test('las rutas del cron no mandan nada fuera de su hora', () => {
  // El 2 de diciembre, comprobar que /api/cron/cierre existía le mandó a la
  // dueña el "cierre del día" a las 7:34 de la mañana: la ruta es pública y
  // contesta a cualquier GET o HEAD. La clave evita el duplicado, no la deshora.
  const fs = require('node:fs');
  const path = require('node:path');
  const fuente = fs.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'cron.js'), 'utf8');

  assert.match(fuente, /fuera_de_hora: true/);
  assert.match(fuente, /diario: \{ enviar: avisarResumenDiario, desde: 6, hasta: 12 \}/);
  assert.match(fuente, /cierre: \{ enviar: avisarCierreDiario, desde: 17, hasta: 23 \}/);

  // Y las horas del cron caen dentro de su franja: 12:00 UTC son las 7:00 de
  // Ica, 23:30 UTC son las 18:30.
  const vercel = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'vercel.json'), 'utf8'));
  const horaDeIca = (cron) => (Number(cron.schedule.split(' ')[1]) + 24 - 5) % 24;
  const porRuta = Object.fromEntries(vercel.crons.map(c => [c.path, horaDeIca(c)]));
  assert.ok(porRuta['/api/cron/diario'] >= 6 && porRuta['/api/cron/diario'] < 12);
  assert.ok(porRuta['/api/cron/cierre'] >= 17 && porRuta['/api/cron/cierre'] < 23);
});
