const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const avisos = require('../server/services/avisos');
const { lineasConVoseo } = require('./ayudas/voseo');

// ═══════════════════════════════════════════════════════════════════
//  Por qué el resumen habla del saldo
//
//  El 4 de diciembre dos clientes escribieron con la cuenta de OpenAI sin
//  saldo. La dueña recibió un aviso por cada uno ("El agente se quedó sin
//  saldo"). Se recargó esa misma tarde y no había forma de decirle que el
//  agente estaba de vuelta. Ahora el resumen siguiente se lo dice, una vez.
// ═══════════════════════════════════════════════════════════════════

const fila = (id, meta) => ({ id, respuesta_ia: JSON.stringify(meta) });
const resumen = (id) => fila(id, { tipo: 'resumen_diario', titulo: 'Tu resumen del viernes 4' });
const sinSaldo = (id) => fila(id, { tipo: 'agente_sin_respuesta', titulo: 'El agente se quedó sin saldo' });
const otraFalla = (id) => fila(id, { tipo: 'agente_sin_respuesta', titulo: 'El agente no pudo contestar' });
const visita = (id) => fila(id, { tipo: 'visita_nueva', titulo: 'Nueva visita HOY a las 17:00' });

/** Una base de mentira que contesta los avisos, de la más nueva a la más vieja. */
function baseConAvisos(filas) {
  const consultas = [];
  return {
    consultas,
    from(tabla) {
      const filtros = { tabla };
      const cadena = {
        select() { return cadena; },
        eq(columna, valor) { filtros[columna] = valor; return cadena; },
        neq() { return cadena; },
        gte() { return cadena; },
        lte() { return cadena; },
        like() { return cadena; },
        in() { return cadena; },
        not() { return cadena; },
        order() { return cadena; },
        limit() { return cadena; },
        then(cumple, falla) {
          consultas.push(filtros);
          const esDeAvisos = tabla === 'mensajes_whatsapp' && filtros.numero_telefono === 'avisos';
          const data = esDeAvisos ? filas.slice().sort((a, b) => b.id - a.id) : [];
          return Promise.resolve({ data, error: null, count: 0 }).then(cumple, falla);
        },
      };
      return cadena;
    },
  };
}

/** Un probador de saldo que cuenta cuántas veces lo llamaron. */
function probador(respuesta) {
  const p = async () => { p.veces += 1; return respuesta; };
  p.veces = 0;
  return p;
}

test('reconoce la falta de saldo en los errores de OpenAI', () => {
  assert.strictEqual(avisos.esFaltaDeSaldo({ status: 429, code: 'credit_balance_exhausted', message: 'You have no credits remaining.' }), true);
  assert.strictEqual(avisos.esFaltaDeSaldo({ code: 'insufficient_quota', message: 'You exceeded your current quota' }), true);
  assert.strictEqual(avisos.esFaltaDeSaldo({ code: 'rate_limit_exceeded', message: 'Rate limit reached' }), false);
  assert.strictEqual(avisos.esFaltaDeSaldo(new Error('socket hang up')), false);
  assert.strictEqual(avisos.esFaltaDeSaldo(null), false);
});

test('después de una falta de saldo, el resumen siguiente dice si volvió', async () => {
  // Lo que pasó el 4 de diciembre: resumen de la mañana y dos faltas en la tarde.
  const filas = [resumen(1), sinSaldo(2), sinSaldo(3)];

  const ya = probador(true);
  assert.strictEqual(await avisos.estadoDelSaldo(baseConAvisos(filas), ya), 'volvio');
  // Se pregunta una vez aunque haya habido dos faltas.
  assert.strictEqual(ya.veces, 1);

  assert.strictEqual(await avisos.estadoDelSaldo(baseConAvisos(filas), probador(false)), 'sigue');

  // Si no se pudo saber (otra falla), no se le dice nada.
  assert.strictEqual(await avisos.estadoDelSaldo(baseConAvisos(filas), probador(null)), null);
});

test('se dice una sola vez: si ya salió un resumen después, no se repite', async () => {
  const p = probador(true);
  assert.strictEqual(await avisos.estadoDelSaldo(baseConAvisos([sinSaldo(1), sinSaldo(2), resumen(3)]), p), null);
  // Y ni siquiera se gasta la consulta a OpenAI.
  assert.strictEqual(p.veces, 0);
});

test('sin falta de saldo no se consulta ni se dice nada', async () => {
  const p = probador(true);
  assert.strictEqual(await avisos.estadoDelSaldo(baseConAvisos([]), p), null);
  assert.strictEqual(await avisos.estadoDelSaldo(baseConAvisos([resumen(1), visita(2)]), p), null);
  // Una falla pasajera del servicio no es falta de saldo.
  assert.strictEqual(await avisos.estadoDelSaldo(baseConAvisos([resumen(1), otraFalla(2)]), p), null);
  assert.strictEqual(p.veces, 0);
});

test('en el resumen es lo primero que lee, justo después del saludo', async () => {
  const base = baseConAvisos([resumen(1), sinSaldo(2)]);

  const cierre = await avisos.armarResumen(base, 'cierre', { probarSaldo: probador(true) });
  const partes = cierre.cuerpo.split('\n\n');
  assert.match(partes[0], /Así cerró el/);
  assert.strictEqual(partes[1], '✅ *Ya recargamos el saldo: estamos en marcha nuevamente.* El agente vuelve a contestarles a todos los clientes.');
  assert.strictEqual(cierre.hay.saldo, 'volvio');
  // No dice cuánto se recargó.
  assert.doesNotMatch(cierre.cuerpo, /\$|S\/|dólar|soles/i);

  const manana = await avisos.armarResumen(baseConAvisos([resumen(1), sinSaldo(2)]), 'manana', { probarSaldo: probador(false) });
  assert.match(manana.cuerpo.split('\n\n')[1], /^⚠️ \*El agente sigue sin saldo\.\*/);

  // Sin nada que decir, el resumen queda como siempre.
  const normal = await avisos.armarResumen(baseConAvisos([resumen(1)]), 'cierre', { probarSaldo: probador(true) });
  assert.doesNotMatch(normal.cuerpo, /saldo/);
  assert.strictEqual(normal.hay.saldo, null);
});

test('nada de voseo en los avisos', () => {
  const archivo = 'server/services/avisos.js';
  const encontradas = lineasConVoseo(fs.readFileSync(path.join(__dirname, '..', archivo), 'utf8'));
  assert.deepStrictEqual(encontradas, [],
    `voseo en ${archivo}: ${encontradas.map(e => `${e.linea}: ${e.texto.trim()}`).join(' | ')}`);
});
