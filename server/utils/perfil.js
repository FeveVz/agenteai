/**
 * El nombre que la persona puso en su perfil de WhatsApp.
 *
 * Twilio lo manda en cada mensaje (ProfileName) y hasta el 5 de diciembre se
 * perdía: de los 232 contactos del Excel de la dueña, solo 8 tenían nombre.
 *
 * Ojo con lo que es: un apodo que la persona eligió, no el nombre que dio. Puede
 * ser «Ventas JR», «Mamá» o «🌸Rosita🌸». Por eso no entra en la memoria del
 * agente (lo trataría como su nombre y dejaría de preguntarlo) ni en el saludo
 * del mensaje sugerido: solo ayuda a la dueña a reconocer a quién le escribe.
 */
function limpiarNombreDePerfil(texto) {
  const limpio = String(texto == null ? '' : texto)
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, ' ')
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!/\p{L}/u.test(limpio)) return null;
  return limpio.slice(0, 60);
}

module.exports = { limpiarNombreDePerfil };
