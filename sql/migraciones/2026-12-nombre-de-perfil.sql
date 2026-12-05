-- ══════════════════════════════════════════════════════════════════
-- El nombre del perfil de WhatsApp de cada comprador
--
-- Twilio manda en cada mensaje el nombre que la persona puso en su perfil
-- (ProfileName) y hasta el 5 de diciembre de 2026 se perdía: de los 232
-- contactos del Excel de clientes por contactar, solo 8 tenían nombre.
--
-- Va en cada mensaje y no en `compradores` a propósito: si se guardara como
-- `compradores.nombre`, el agente lo leería como el nombre que dio la persona
-- («Se llama Ventas JR») y dejaría de preguntárselo. Solo lo usa el Excel.
--
-- Es idempotente. El código funciona sin esta columna: el webhook reintenta
-- sin ella y el Excel sale sin el nombre de perfil.
--
--   Supabase → SQL Editor → pegar → Run.
-- ══════════════════════════════════════════════════════════════════

ALTER TABLE mensajes_whatsapp ADD COLUMN IF NOT EXISTS nombre_perfil TEXT;

COMMENT ON COLUMN mensajes_whatsapp.nombre_perfil IS
  'Nombre del perfil de WhatsApp (ProfileName de Twilio) en los mensajes del comprador. Es un apodo elegido por la persona: solo para el Excel de la dueña, el agente no lo lee.';
