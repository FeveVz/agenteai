const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const apertura = require('../server/services/apertura');
const { lineasConVoseo, tieneVoseo } = require('./ayudas/voseo');

// ═══════════════════════════════════════════════════════════════════
//  Por qué existe la apertura corta
//
//  Medido el 2 de diciembre: 215 de 253 personas abrieron con el texto que
//  arma el anuncio, y 106 no volvieron a escribir después de la primera
//  respuesta. El prompt pide desde setiembre que esa respuesta no pase de 60
//  palabras y el modelo no lo cumple: en la última semana con campaña se
//  pasaron 49 de 58, con mediana de 92.
//
//  Así que a la mitad de los que llegan de un anuncio la primera respuesta se
//  la arma el código, y la otra mitad sigue con el modelo para poder comparar.
// ═══════════════════════════════════════════════════════════════════

// El catálogo tal como está cargado: son textos públicos de venta.
const PROYECTOS = [
  {
    nombre: 'Condominio Hacienda Chacarilla',
    tipo: 'Condominio campestre — lotes y casas',
    descripcion: 'Condominio rodeado de naturaleza, pensado para casa de verano, campo o inversión. Está en plena ruta del pisco y del vino, a 18 minutos de Ica y 2 minutos de la plaza de San Juan Bautista.',
    precio_desde: 'Desde S/80,000 en pre-venta. Al contado S/70,000',
  },
  {
    nombre: 'Condominio Campestre Pecano Real',
    tipo: 'Condominio campestre — lotes y casas',
    descripcion: 'Condominio levantado sobre un sembrío de pecanos, acogedor y rodeado de naturaleza. A 13 minutos de Ica y 7 del hospital Socorro. Ideal para primera vivienda o inversión.',
    precio_desde: 'Desde S/75,000 en pre-venta. Al contado S/65,000.',
  },
  {
    nombre: 'Condominio Campestre Trébol Club',
    tipo: 'Condominio campestre — lotes',
    descripcion: 'En la zona de condominios más exclusiva de Ica, junto a la nueva Angostura. A 7 minutos de la Panamericana y 20 de la plaza de armas.',
    precio_desde: 'Desde S/75,000. Al contado S/65,000.',
  },
  {
    nombre: 'Condominio Viñedos de Parcona',
    tipo: 'Condominio — lotes',
    descripcion: 'Condominio pensado para primera vivienda: cerca de colegios, hospitales y la municipalidad. A 10 minutos de Ica y 3 de la Curva.',
    precio_desde: 'Desde S/65,000 en pre-venta. Al contado S/60,000. Precio de lista S/67,000.',
  },
  {
    nombre: 'Urbanización Torres de Parcona',
    tipo: 'Urbanización — lotes',
    descripcion: 'Últimos lotes para primera vivienda. Cerca de colegios, hospitales y la municipalidad, a 10 minutos de Ica y 3 de la Curva.',
    precio_desde: 'Desde S/65,000. Al contado S/60,000.',
  },
];

// Los dos textos con los que abrieron 213 personas, copiados de la base.
const ANUNCIO_TORRES = '¡Hola! Quiero más información de las Urbanización Torres de Parcona';
const ANUNCIO_CHACARILLA = '¡Hola! Quiero más información de Hacienda Chacarilla';

/** Un número inventado que cae en el grupo pedido. */
function numeroDelGrupo(grupo) {
  for (let i = 0; i < 500; i++) {
    const numero = `+519${String(11110000 + i)}`;
    if (apertura.grupoDe(numero, 'mitad') === grupo) return numero;
  }
  throw new Error(`No apareció ningún número del grupo ${grupo}`);
}

test('reconoce el texto de los anuncios y sabe de qué proyecto es', () => {
  assert.strictEqual(apertura.proyectoDelAnuncio(ANUNCIO_TORRES, PROYECTOS).nombre, 'Urbanización Torres de Parcona');
  // El anuncio dice el nombre a medias: tiene que calzar con uno solo.
  assert.strictEqual(apertura.proyectoDelAnuncio(ANUNCIO_CHACARILLA, PROYECTOS).nombre, 'Condominio Hacienda Chacarilla');
  assert.strictEqual(apertura.proyectoDelAnuncio('hola quiero mas informacion de trebol club.', PROYECTOS).nombre,
    'Condominio Campestre Trébol Club');
});

test('si la persona le agregó algo al anuncio, eso ya es una pregunta', () => {
  // Los cuatro salieron de la base. El primero pregunta el precio: contestarle
  // con la apertura de siempre sería no haberlo leído.
  for (const texto of [
    '¡Hola! Quiero más información de Hacienda Chacarilla cuanto es El costo',
    '¡Hola! Quiero más información de Hacienda Chacarilla info',
    '¡Hola! Quiero más información',
    'Buenas tardes,quiero mas información de los lotes',
    'Hola',
    'Q precio tienen los terrenos',
  ]) {
    assert.strictEqual(apertura.proyectoDelAnuncio(texto, PROYECTOS), null, texto);
  }
});

test('un nombre que calza con dos proyectos no lo decide el código', () => {
  // "Parcona" está en Torres de Parcona y en Viñedos de Parcona.
  assert.strictEqual(apertura.proyectoDelAnuncio('¡Hola! Quiero más información de Parcona', PROYECTOS), null);
  assert.strictEqual(apertura.proyectoDelAnuncio('¡Hola! Quiero más información de Los Álamos', PROYECTOS), null);
});

test('la apertura corta cumple lo que el modelo no cumplía', () => {
  for (const proyecto of PROYECTOS) {
    const texto = apertura.aperturaCorta(proyecto);
    assert.ok(texto, proyecto.nombre);

    // El tope que el prompt pide desde setiembre.
    assert.ok(apertura.contarPalabras(texto) <= apertura.TOPE_DE_PALABRAS,
      `${proyecto.nombre}: ${apertura.contarPalabras(texto)} palabras`);

    // Nombra el proyecto y trae UN precio: el "desde".
    assert.ok(texto.includes(`*${proyecto.nombre}*`));
    assert.strictEqual((texto.match(/S\/\d/g) || []).length, 1, proyecto.nombre);

    // Lo que espantaba en el primer mensaje queda para cuando pregunten.
    assert.doesNotMatch(texto, /inicial|cuota|contado|financi/i, proyecto.nombre);

    // Una sola pregunta, al final y en su propia línea.
    assert.strictEqual((texto.match(/\?/g) || []).length, 1, proyecto.nombre);
    assert.ok(texto.endsWith(`\n\n${apertura.PREGUNTA}`));

    // Formato de WhatsApp y español de acá.
    assert.doesNotMatch(texto, /\*\*|^#|\]\(/m);
    assert.strictEqual(tieneVoseo(texto), false, proyecto.nombre);
  }
});

test('toma el precio "desde" y no el de contado', () => {
  const torres = apertura.aperturaCorta(PROYECTOS[4]);
  assert.match(torres, /Lotes desde \*S\/65,000\*\./);
  assert.doesNotMatch(torres, /60,000/);

  // El de Viñedos trae tres precios en el mismo campo.
  const vinedos = apertura.aperturaCorta(PROYECTOS[3]);
  assert.match(vinedos, /desde \*S\/65,000\*/);
  assert.doesNotMatch(vinedos, /60,000|67,000/);
});

test('con un catálogo flojo no inventa ni corta un dato a la mitad', () => {
  // Sin descripción y sin precio no hay nada que decir: contesta el modelo.
  assert.strictEqual(apertura.aperturaCorta({ nombre: 'Los Álamos', tipo: 'Lotes' }), null);
  assert.strictEqual(apertura.aperturaCorta({ nombre: '', descripcion: 'Algo.' }), null);

  // Sin precio, no aparece la palabra "desde".
  const sinPrecio = apertura.aperturaCorta({ nombre: 'Los Álamos', tipo: 'Lotes', descripcion: 'A cinco minutos del centro.' });
  assert.match(sinPrecio, /A cinco minutos del centro\./);
  assert.doesNotMatch(sinPrecio, /desde/);
  // Y sin artículo cuando el nombre no dice qué es.
  assert.match(sinPrecio, /te interese \*Los Álamos\*/);

  // Una descripción que no entra completa pierde oraciones enteras, nunca media.
  const larga = apertura.aperturaCorta({
    nombre: 'Condominio Las Dunas',
    tipo: 'Condominio — lotes',
    descripcion: 'Queda en Av. Los Maestros, a dos cuadras del óvalo. '
      + `${'Tiene parques, veredas, pistas, portería, cerco y juegos para los más chicos de la casa. '.repeat(4)}`
      + 'Esta última no entra.',
    precio_desde: 'Desde S/ 50,000',
  });
  assert.ok(apertura.contarPalabras(larga) <= apertura.TOPE_DE_PALABRAS);
  // "Av." no parte la oración en dos.
  assert.match(larga, /Queda en Av\. Los Maestros, a dos cuadras del óvalo\./);
  assert.doesNotMatch(larga, /Esta última no entra/);
  assert.match(larga, /Lotes desde \*S\/50,000\*\.\n\n/);
});

test('el grupo sale del número: siempre el mismo y mitad y mitad', () => {
  const numero = '+51987654321';
  assert.strictEqual(apertura.grupoDe(numero, 'mitad'), apertura.grupoDe(numero, 'mitad'));

  let corta = 0;
  for (let i = 0; i < 4000; i++) {
    if (apertura.grupoDe(`+519${String(10000000 + i * 7)}`, 'mitad') === 'corta') corta++;
  }
  assert.ok(corta > 1800 && corta < 2200, `corta: ${corta} de 4000`);

  // Los que llegan sin número también tienen grupo.
  assert.match(apertura.grupoDe('PE.2104140390227158', 'mitad'), /^(corta|actual)$/);

  // Cuando la prueba termina, se deja una sola para todos.
  assert.strictEqual(apertura.grupoDe(numero, 'todos'), 'corta');
  assert.strictEqual(apertura.grupoDe(numero, 'apagada'), 'actual');
});

test('solo le toca al primer mensaje de alguien nuevo, y solo a su mitad', () => {
  const deLaCorta = numeroDelGrupo('corta');
  const delModelo = numeroDelGrupo('actual');
  const turno = (extra) => apertura.aperturaParaEsteTurno({
    numero: deLaCorta, mensaje: ANUNCIO_TORRES, historial: [], proyectos: PROYECTOS, ...extra,
  });

  assert.match(turno(), /Torres de Parcona/);

  // A la otra mitad le contesta el modelo, como siempre.
  assert.strictEqual(turno({ numero: delModelo }), null);

  // Quien vuelve a tocar el anuncio semanas después ya tiene una conversación.
  assert.strictEqual(turno({ historial: [{ remitente: 'usuario', contenido_mensaje: ANUNCIO_TORRES }] }), null);

  // Lo que no es el texto de un anuncio no se toca.
  assert.strictEqual(turno({ mensaje: 'Hola, cuánto cuesta un lote?' }), null);

  // Y si el anuncio es de un proyecto que no está cargado, tampoco.
  assert.strictEqual(turno({ mensaje: '¡Hola! Quiero más información de Las Garzas' }), null);
});

test('la apertura corta sale sin llamar al modelo', async () => {
  // Una base de mentira que solo sabe devolver el catálogo.
  const rutaDb = require.resolve('../server/db');
  const consulta = { select() { return consulta; }, eq() { return consulta; }, order() { return consulta; } };
  consulta.then = (cumple, falla) => Promise.resolve({ data: PROYECTOS, error: null }).then(cumple, falla);
  require.cache[rutaDb] = {
    id: rutaDb, filename: rutaDb, loaded: true,
    exports: { obtenerSupabase: () => ({ from: () => consulta }) },
  };

  // Sin clave, cualquier intento de usar el modelo revienta: es la prueba de
  // que la corta no pasa por ahí.
  delete process.env.OPENAI_API_KEY;
  const { procesarMensajeConIA } = require('../server/services/openai');

  const r = await procesarMensajeConIA(numeroDelGrupo('corta'), ANUNCIO_TORRES, { nombre_agencia: 'Pamela Barrios' }, []);
  assert.strictEqual(r.texto, apertura.aperturaCorta(PROYECTOS[4]));
  assert.deepStrictEqual(r.imagenes, []);

  // La otra mitad sí va al modelo (y acá, sin clave, falla).
  await assert.rejects(
    procesarMensajeConIA(numeroDelGrupo('actual'), ANUNCIO_TORRES, { nombre_agencia: 'Pamela Barrios' }, []),
  );
});

test('la prueba se puede medir y tiene fecha de inicio', () => {
  assert.match(apertura.PRUEBA_DESDE, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  assert.ok(['mitad', 'todos', 'apagada'].includes(apertura.MODO));

  const medir = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'medir-apertura.mjs'), 'utf8');
  // Mide con las mismas reglas con las que se reparte, no con una copia.
  assert.match(medir, /require\('\.\.\/server\/services\/apertura'\)/);
  // Y no escribe nada.
  assert.doesNotMatch(medir, /\.(insert|update|delete|upsert)\(/);
});

test('nada de voseo en la apertura ni en su medición', () => {
  for (const archivo of ['server/services/apertura.js', 'scripts/medir-apertura.mjs']) {
    const contenido = fs.readFileSync(path.join(__dirname, '..', archivo), 'utf8');
    const encontradas = lineasConVoseo(contenido);
    assert.deepStrictEqual(encontradas, [],
      `voseo en ${archivo}: ${encontradas.map(e => `${e.linea}: ${e.texto.trim()}`).join(' | ')}`);
  }
});
