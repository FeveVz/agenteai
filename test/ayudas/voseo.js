/**
 * Detector de voseo argentino, para las pruebas que barren el código buscando
 * textos que no deberían llegarle a un comprador peruano ni a Pamela.
 *
 * El detector se mudó a server/utils/voseo.js cuando el seguimiento
 * automático empezó a necesitarlo en producción, para revisar lo que escribe
 * el modelo antes de mandarlo. Sigue habiendo UNA sola versión: las dos
 * primeras, escritas por separado, tenían el mismo defecto con el `\b`.
 */

module.exports = require('../../server/utils/voseo');
