const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');

const { revisarCatalogo, bloqueDelCatalogo, fechasDelTexto, preciosAlContado } = require('../server/services/catalogo');
const { montosDe, revisarMontos, pedidoDeCorreccion, quitarFrases } = require('../server/services/montos');
const { limpiarNombreDePerfil } = require('../server/utils/perfil');
const avisos = require('../server/services/avisos');
const { lineasConVoseo } = require('./ayudas/voseo');
const { sinComentarios } = require('./ayudas/fuente');

// ═══════════════════════════════════════════════════════════════════
//  Un catálogo de mentira con los mismos problemas que tenía el real el
//  5 de diciembre de 2026: una fecha de títulos vencida, entregas que vencen
//  ese mes y dos precios al contado en dos campos.
// ═══════════════════════════════════════════════════════════════════

const HOY = '2026-12-05';

const CATALOGO = [
  {
    nombre: 'Urbanización Torres de Parcona', activo: true,
    precio_desde: 'Desde S/65,000. Al contado S/60,000.',
    financiamiento: 'Inicial desde 50% y cuotas.',
    entrega_titulo: 'Independización y títulos EN PROCESO, previstos para noviembre de 2026.',
  },
  {
    nombre: 'Condominio Hacienda Chacarilla', activo: true,
    precio_desde: 'Desde S/80,000 en pre-venta. Al contado S/70,000',
    financiamiento: 'Inicial 20% (S/16,000) y 72 cuotas de S/889. Al contado desde S/59,900 — hasta agotar stock, reservando en la visita.',
    estado_comercial: 'Pre-venta — entrega diciembre 2026',
  },
  {
    nombre: 'Condominio Campestre Pecano Real', activo: true,
    precio_desde: 'Desde S/75,000 en pre-venta. Al contado S/65,000.',
    financiamiento: 'Inicial 30% (S/19,500) y cuotas de S/1,060.',
    descripcion: 'Lanzado en marzo de 2025, con club house.',
    estado_comercial: 'Pre-venta — entrega diciembre 2027',
  },
  {
    nombre: 'Condominio Viñedos de Parcona', activo: false,
    entrega_titulo: 'Títulos previstos para octubre de 2026.',
  },
];

// ── El catálogo ────────────────────────────────────────────────────

test('encuentra las fechas «mes de año» con la frase donde están', () => {
  const f = fechasDelTexto('Independización y títulos EN PROCESO, previstos para noviembre de 2026. Partida N° 4.');
  assert.deepStrictEqual(f.map(x => [x.mes, x.anio]), [[11, 2026]]);
  assert.strictEqual(f[0].frase, 'Independización y títulos EN PROCESO, previstos para noviembre de 2026');
  assert.deepStrictEqual(fechasDelTexto('entrega setiembre del 2027').map(x => x.mes), [9]);
});

test('una fecha vencida y una que vence este mes; las futuras y las sueltas no se reclaman', () => {
  const r = revisarCatalogo(CATALOGO, HOY);
  assert.deepStrictEqual(r.vencidas.map(v => [v.proyecto, v.campo]), [['Torres de Parcona', 'entrega_titulo']]);
  assert.deepStrictEqual(r.esteMes.map(v => [v.proyecto, v.campo]), [['Hacienda Chacarilla', 'estado_comercial']]);
  // «Lanzado en marzo de 2025» no promete nada; diciembre de 2027 todavía no
  // llega; y un proyecto apagado no se lee.
  const todo = JSON.stringify(r);
  assert.doesNotMatch(todo, /marzo|2027|Viñedos/);
});

test('dos precios al contado en el mismo proyecto; una promoción aparte no es contradicción', () => {
  const r = revisarCatalogo(CATALOGO, HOY);
  assert.deepStrictEqual(r.precios.map(p => [p.proyecto, p.montos]), [['Hacienda Chacarilla', [70000, 59900]]]);
  assert.match(r.precios[0].condiciones[1], /reservando en la visita/);

  const separado = [{
    ...CATALOGO[1],
    financiamiento: 'Inicial 20% (S/16,000) y 72 cuotas de S/889.',
    promocion: 'Al contado S/59,900 hasta el 31 de diciembre, reservando en la visita.',
  }];
  assert.deepStrictEqual(revisarCatalogo(separado, HOY).precios, []);
});

test('«S/70,000 144 m²» son dos números: los miles no van con espacio', () => {
  assert.deepStrictEqual(preciosAlContado('Al contado S/70,000\n144 m²').map(p => p.monto), [70000]);
  assert.deepStrictEqual(montosDe('Al contado S/70,000 144 m². Cuota S/889.'), [70000, 889]);
  assert.deepStrictEqual(montosDe('unos 30 mil soles'), [30000]);
});

test('el bloque para la dueña: una línea por proyecto y una sola pregunta', () => {
  const b = bloqueDelCatalogo(revisarCatalogo(CATALOGO, HOY));
  const lineas = b.split('\n');
  assert.match(lineas[0], /Datos del catálogo para revisar/);
  assert.strictEqual(lineas.filter(l => l.startsWith('• ')).length, 2);
  assert.match(b, /\*Torres de Parcona:\* Títulos para noviembre 2026 \(ya pasó\)\./);
  assert.match(b, /\*Hacienda Chacarilla:\* Entrega para diciembre 2026 \(vence este mes\); dos precios al contado: S\/70,000 y S\/59,900\./);
  assert.match(lineas[lineas.length - 1], /^¿Me confirmas cuáles son las fechas nuevas y si el precio más bajo es la promoción/);
  assert.match(b, /campo «Promoción»/);
  assert.ok(b.length < 700, `muy largo para WhatsApp: ${b.length}`);
  assert.strictEqual(bloqueDelCatalogo({ vencidas: [], esteMes: [], precios: [] }), '');
});

// ── El resumen ─────────────────────────────────────────────────────

/** Una base de mentira: proyectos y avisos, lo demás vacío. */
function base({ proyectos = CATALOGO, avisosPrevios = [] } = {}) {
  return {
    from(tabla) {
      const filtros = { tabla };
      const cadena = {
        select() { return cadena; }, eq(c, v) { filtros[c] = v; return cadena; }, neq() { return cadena; },
        gte() { return cadena; }, lte() { return cadena; }, lt() { return cadena; }, like() { return cadena; },
        in() { return cadena; }, not() { return cadena; }, order() { return cadena; }, limit() { return cadena; },
        then(cumple, falla) {
          let data = [];
          if (tabla === 'proyectos') data = proyectos.filter(p => filtros.activo === undefined || p.activo === filtros.activo);
          if (tabla === 'mensajes_whatsapp' && filtros.numero_telefono === 'avisos') data = avisosPrevios;
          return Promise.resolve({ data, error: null, count: 0 }).then(cumple, falla);
        },
      };
      return cadena;
    },
  };
}

const resumenPrevio = (cuerpo) => ({ id: 1, recibido_en: new Date().toISOString(), respuesta_ia: JSON.stringify({ tipo: 'resumen_diario', titulo: 'Cierre', cuerpo }) });

test('el cierre lleva el bloque del catálogo, antes del pedido de respuesta', async () => {
  const r = await avisos.armarResumen(base(), 'cierre', { probarSaldo: async () => null });
  const partes = r.cuerpo.split('\n\n');
  assert.match(partes[partes.length - 2], /^📋 \*Datos del catálogo para revisar\*/);
  assert.match(partes[partes.length - 1], /^Respóndeme/);
  assert.strictEqual(r.hay.catalogo, true);
});

test('no se repite: si un resumen de los últimos tres días ya lo dijo igual, no sale', async () => {
  const bloque = bloqueDelCatalogo(revisarCatalogo(CATALOGO, avisosHoy()));
  assert.strictEqual(await avisos.bloqueCatalogo(base({ avisosPrevios: [resumenPrevio(`Hola.\n\n${bloque}\n\nRespóndeme`)] }), avisosHoy()), '');
  // Si cambió algo (otro texto), vuelve a salir.
  assert.notStrictEqual(await avisos.bloqueCatalogo(base({ avisosPrevios: [resumenPrevio('Hola.\n\n📋 otra lista')] }), avisosHoy()), '');
  // Sin nada que revisar, nada.
  assert.strictEqual(await avisos.bloqueCatalogo(base({ proyectos: [] }), avisosHoy()), '');
});

function avisosHoy() {
  return new Date(Date.now() - 5 * 3600000).toISOString().slice(0, 10);
}

test('un mensaje de más de 1500 caracteres se manda en partes, cortadas entre párrafos', () => {
  assert.deepStrictEqual(avisos.partirMensaje('corto'), ['corto']);
  const parrafos = Array.from({ length: 8 }, (_, i) => `Párrafo ${i}: ${'x'.repeat(300)}`);
  const partes = avisos.partirMensaje(parrafos.join('\n\n'));
  assert.ok(partes.length >= 2);
  assert.ok(partes.every(p => p.length <= 1500));
  assert.strictEqual(partes.join('\n\n'), parrafos.join('\n\n'));
  // Un párrafo gigante también se corta, y no se pierde nada.
  const gigante = 'y'.repeat(4000);
  const trozos = avisos.partirMensaje(gigante);
  assert.ok(trozos.every(p => p.length <= 1500));
  assert.strictEqual(trozos.join('').replace(/\n/g, ''), gigante);
});

// ── Los montos ─────────────────────────────────────────────────────

const PROYECTOS = CATALOGO.filter(p => p.activo);
const CORRECCIONES = [{ debio_decir: 'En Urbanización Torres de Parcona la inicial va desde 50% de inicial' }];

test('el caso real: la inicial de otro proyecto dicha para Torres de Parcona', () => {
  const texto = 'En *Torres de Parcona* el lote está a S/65,000. Si prefieres financiar, puedes hacerlo con un 30% de inicial (S/19,500) y cuotas de hasta S/1,060.';
  const p = revisarMontos(texto, { proyectos: PROYECTOS, correcciones: CORRECCIONES });
  assert.deepStrictEqual(p.map(x => [x.proyecto, x.montos]), [['Urbanización Torres de Parcona', [19500, 1060]]]);
  // Los mismos números en el proyecto correcto pasan.
  assert.deepStrictEqual(revisarMontos('En Pecano Real: 30% de inicial (S/19,500) y cuotas de S/1,060.', { proyectos: PROYECTOS }), []);
});

test('pasan las cuentas hechas con los datos del proyecto y lo que dijo el comprador', () => {
  const ok = (texto, extra = {}) => assert.deepStrictEqual(revisarMontos(texto, { proyectos: PROYECTOS, correcciones: CORRECCIONES, ...extra }), [], texto);
  ok('En Torres de Parcona, al contado hay un descuento de S/5,000.'); // 65,000 − 60,000
  ok('En Torres de Parcona la inicial del 50% es S/30,000.'); // 50% de 60,000
  ok('En Torres de Parcona, con tus S/10,000 de inicial no alcanza.', { montosDelCliente: [10000] });
});

test('una frase sin proyecto hereda el último nombrado; con dos proyectos no se juzga', () => {
  const heredada = revisarMontos('Te cuento de Torres de Parcona. La cuota inicial es S/19,500.', { proyectos: PROYECTOS });
  assert.deepStrictEqual(heredada.map(x => x.montos), [[19500]]);
  assert.deepStrictEqual(revisarMontos('Torres de Parcona y Pecano Real van desde S/19,500.', { proyectos: PROYECTOS }), []);
  assert.deepStrictEqual(revisarMontos('Los lotes van desde S/19,500.', { proyectos: PROYECTOS }), []);
});

test('la nota para reescribir y el último recurso', () => {
  const problemas = [{ proyecto: 'Urbanización Torres de Parcona', montos: [19500, 1060], frase: 'Inicial S/19,500 y cuotas de S/1,060.' }];
  assert.match(pedidoDeCorreccion(problemas), /S\/19,500, S\/1,060 para Urbanización Torres de Parcona/);
  const quitado = quitarFrases('Hola. Inicial S/19,500 y cuotas de S/1,060. ¿Te muestro fotos?', problemas);
  assert.doesNotMatch(quitado, /19,500/);
  assert.match(quitado, /^Hola\. ¿Te muestro fotos\?\n\nLos montos exactos de Urbanización Torres de Parcona te los confirma un asesor\.$/);
});

// ── La revisión antes de enviar, con un modelo y una base de mentira ──

function modelo(respuestas) {
  const llamadas = [];
  return {
    llamadas,
    chat: { completions: { create: async (pedido) => { llamadas.push(pedido); return { choices: [{ message: { content: respuestas.shift() } }] }; } } },
  };
}

function baseDeMontos({ falla = false } = {}) {
  let lecturas = 0;
  return {
    get lecturas() { return lecturas; },
    from(tabla) {
      lecturas++;
      const cadena = {
        select() { return cadena; }, eq() { return cadena; },
        then(cumple, falla2) {
          if (falla) return Promise.resolve({ data: null, error: new Error('sin base') }).then(cumple, falla2);
          const data = tabla === 'proyectos' ? PROYECTOS : CORRECCIONES;
          return Promise.resolve({ data, error: null }).then(cumple, falla2);
        },
      };
      return cadena;
    },
  };
}

// openai.js carga el cliente de OpenAI recién cuando se usa: requerirlo no llama a nadie.
const { revisarMontosAntesDeEnviar } = require('../server/services/openai');
const MALO = 'En Torres de Parcona puedes dar 30% de inicial (S/19,500) y cuotas de S/1,060.';

test('sin montos no se toca la base ni el modelo', async () => {
  const db = baseDeMontos(); const ia = modelo([]);
  const t = await revisarMontosAntesDeEnviar({ openai: ia, mensajes: [], texto: '¿Te muestro fotos?', historial: [], mensajeUsuario: 'hola', supabase: db });
  assert.strictEqual(t, '¿Te muestro fotos?');
  assert.strictEqual(db.lecturas, 0);
  assert.strictEqual(ia.llamadas.length, 0);
});

test('un monto ajeno: el modelo reescribe una vez con la nota y sale la versión buena', async () => {
  const ia = modelo(['En Torres de Parcona la inicial es desde el 50%: S/30,000 sobre S/60,000 al contado.']);
  const t = await revisarMontosAntesDeEnviar({ openai: ia, mensajes: [{ role: 'system', content: 'x' }], texto: MALO, historial: [], mensajeUsuario: '¿y la inicial?', supabase: baseDeMontos() });
  assert.match(t, /S\/30,000/);
  assert.strictEqual(ia.llamadas.length, 1);
  const ultimo = ia.llamadas[0].messages.at(-1);
  assert.strictEqual(ultimo.role, 'system');
  assert.match(ultimo.content, /REVISA TU BORRADOR/);
  assert.strictEqual(ia.llamadas[0].messages.at(-2).content, MALO);
});

test('si la reescritura sigue mal, se sacan esas frases; si la base falla, sale el borrador', async () => {
  const sigue = await revisarMontosAntesDeEnviar({ openai: modelo([MALO]), mensajes: [], texto: MALO, historial: [], mensajeUsuario: '', supabase: baseDeMontos() });
  assert.doesNotMatch(sigue, /19,500/);
  assert.match(sigue, /te los confirma un asesor/);

  const sinBase = await revisarMontosAntesDeEnviar({ openai: modelo([]), mensajes: [], texto: MALO, historial: [], mensajeUsuario: '', supabase: baseDeMontos({ falla: true }) });
  assert.strictEqual(sinBase, MALO);
});

// ── El nombre de perfil ────────────────────────────────────────────

test('el nombre de perfil se limpia de emojis y de basura', () => {
  assert.strictEqual(limpiarNombreDePerfil('🌸Rosita🌸'), 'Rosita');
  assert.strictEqual(limpiarNombreDePerfil('  José   Quispe '), 'José Quispe');
  assert.strictEqual(limpiarNombreDePerfil('🙂🙂'), null);
  assert.strictEqual(limpiarNombreDePerfil('.'), null);
  assert.strictEqual(limpiarNombreDePerfil(undefined), null);
  assert.strictEqual(limpiarNombreDePerfil('a'.repeat(100)).length, 60);
});

test('si a la base le falta una columna, se saca solo esa y el audio se guarda igual', async () => {
  const { insertarMensaje } = require('../server/routes/webhook');
  const intentos = [];
  const db = {
    from() {
      return {
        insert(fila) {
          intentos.push(Object.keys(fila).sort().join(','));
          const error = 'nombre_perfil' in fila ? { message: "Could not find the 'nombre_perfil' column of 'mensajes_whatsapp' in the schema cache" } : null;
          return { select() { return { single: async () => (error ? { data: null, error } : { data: { id: 7 }, error: null }) }; } };
        },
      };
    },
  };
  const base = { numero_telefono: '+51900000000', contenido_mensaje: '[nota de voz]', remitente: 'usuario', tipo_mensaje: 'audio_entrante' };
  const id = await insertarMensaje(db, base, { medio_url: 'https://api.twilio.com/x', nombre_perfil: 'Rosa' });
  assert.strictEqual(id, 7);
  assert.match(intentos[1], /medio_url/);
  assert.doesNotMatch(intentos[1], /nombre_perfil/);
  // El siguiente ya no lo intenta: se recuerda la columna, no el juego entero.
  await insertarMensaje(db, base, { medio_url: 'https://api.twilio.com/y', nombre_perfil: 'Rosa' });
  assert.strictEqual(intentos.length, 3);
  assert.match(intentos[2], /medio_url/);
});

// ── El Excel: Estado y Notas de la lista anterior ──────────────────

test('la lista nueva trae el Estado y las Notas de la anterior, por número', (t) => {
  const python = spawnSync('python', ['-c', 'import openpyxl'], { encoding: 'utf8' });
  if (python.status !== 0) { t.skip('no hay Python con openpyxl en esta máquina'); return; }

  const carpeta = fs.mkdtempSync(path.join(os.tmpdir(), 'reporte-'));
  const scripts = path.join(__dirname, '..', 'scripts');
  const datos = {
    generado: '2026-12-05T10:00:00', duena: 'Pamela Barrios', fuera: {}, proximas: [],
    filas: [
      { prioridad: 1, caso: 'sin_respuesta', motivo: 'm', nombre: 'Rosa (perfil de WhatsApp)', telefono: '+51911111111', proyecto: 'Torres', ultimo_mensaje: '2026-12-04T10:00:00', dias: 1, mensajes_suyos: 2, que_busca: '', lo_ultimo_que_dijo: '', mensaje: 'Hola', enlace: 'https://wa.me/51911111111' },
      { prioridad: 2, caso: 'solo_la_ficha', motivo: 'm', nombre: '', telefono: '+51922222222', proyecto: '', ultimo_mensaje: '2026-12-03T10:00:00', dias: 2, mensajes_suyos: 1, que_busca: '', lo_ultimo_que_dijo: '', mensaje: 'Hola', enlace: 'https://wa.me/51922222222' },
    ],
  };
  const json = path.join(carpeta, 'contactos.json');
  fs.writeFileSync(json, JSON.stringify(datos), 'utf8');
  const primera = path.join(carpeta, 'Clientes por contactar - Pamela - 2026-12-04.xlsx');
  const segunda = path.join(carpeta, 'Clientes por contactar - Pamela - 2026-12-05.xlsx');

  const correr = (args) => spawnSync('python', [path.join(scripts, 'reporte_contactos.py'), ...args], { encoding: 'utf8' });
  assert.strictEqual(correr([json, primera]).status, 0);

  // La dueña marca a Rosa como contactada y le anota algo.
  const marcar = `
import sys
sys.path.insert(0, r"${scripts}")
from openpyxl import load_workbook
import reporte_contactos as r
wb = load_workbook(r"${primera}")
ws = wb[r.HOJA]
ws.cell(row=r.PRIMERA, column=r.COL["Estado"], value="Contactado")
ws.cell(row=r.PRIMERA, column=r.COL["Notas"], value="5/12, va el sábado con su esposo")
wb.save(r"${primera}")
`;
  assert.strictEqual(spawnSync('python', ['-c', marcar], { encoding: 'utf8' }).status, 0);

  const salida = correr([json, segunda, primera]);
  assert.strictEqual(salida.status, 0, salida.stderr);
  assert.match(salida.stdout, /De la lista anterior: 1 con Estado o Notas/);

  const leer = `
import sys
sys.path.insert(0, r"${scripts}")
from openpyxl import load_workbook
import reporte_contactos as r
ws = load_workbook(r"${segunda}")[r.HOJA]
for fila in range(r.PRIMERA, r.PRIMERA + 2):
    print(ws.cell(row=fila, column=r.COL["Estado"]).value, "|", ws.cell(row=fila, column=r.COL["Notas"]).value)
print(ws["A2"].value)
`;
  const leido = spawnSync('python', ['-c', leer], { encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
  const lineas = leido.stdout.trim().split(/\r?\n/);
  assert.strictEqual(lineas[0], 'Contactado | 5/12, va el sábado con su esposo');
  assert.strictEqual(lineas[1], 'Pendiente | None');
  assert.match(lineas[2], /El Estado y las Notas de 1 vienen de tu lista anterior/);
});

// ── Que todo esté conectado ────────────────────────────────────────

test('el agente revisa los montos antes de mandar, y lee la disponibilidad del panel', () => {
  const fuente = sinComentarios(fs.readFileSync(path.join(__dirname, '..', 'server', 'services', 'openai.js'), 'utf8'));
  assert.match(fuente, /const texto = await revisarMontosAntesDeEnviar\(/);
  assert.match(fuente, /p\.lotes_disponibles \|\| p\.disponibilidad/);
});

test('el webhook guarda el nombre de perfil y el panel edita los campos nuevos', () => {
  const webhook = sinComentarios(fs.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'webhook.js'), 'utf8'));
  assert.match(webhook, /nombre_perfil: limpiarNombreDePerfil\(req\.body\?\.ProfileName\)/);
  const { CAMPOS_OPCIONALES } = require('../server/routes/proyectos');
  for (const campo of ['promocion', 'reserva', 'bonos', 'punto_encuentro']) assert.ok(CAMPOS_OPCIONALES.includes(campo), campo);
  const panel = fs.readFileSync(path.join(__dirname, '..', 'client', 'src', 'components', 'TabProyectos.jsx'), 'utf8');
  for (const campo of ['promocion', 'reserva', 'bonos', 'punto_encuentro']) assert.match(panel, new RegExp(`name="${campo}"`));
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'sql', 'migraciones', '2026-12-nombre-de-perfil.sql')));
});

test('nada de voseo en lo nuevo', () => {
  for (const archivo of ['server/services/catalogo.js', 'server/services/montos.js', 'server/utils/perfil.js', 'client/src/components/TabProyectos.jsx', 'scripts/reporte_contactos.py']) {
    const encontradas = lineasConVoseo(fs.readFileSync(path.join(__dirname, '..', archivo), 'utf8'));
    assert.deepStrictEqual(encontradas, [], `voseo en ${archivo}: ${encontradas.map(e => `${e.linea}: ${e.texto.trim()}`).join(' | ')}`);
  }
});
