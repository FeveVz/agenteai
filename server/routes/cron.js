/**
 * Lo que corre solo, a sus horas.
 *
 * Son los dos mensajes del día para la dueña: el de la mañana y el de la
 * tarde. Nada de lo que corre acá le escribe a un cliente: el seguimiento
 * automático se apagó el 2 de diciembre de 2026 y lo reemplaza el reporte en
 * Excel (scripts/reporte-contactos.mjs), con el que la dueña escribe ella.
 *
 * Vercel llama a esta ruta cada mañana (ver vercel.json). Le manda a la dueña
 * el resumen del día: las visitas de hoy y de mañana con su punto de recojo,
 * los clientes que pidieron hablar con ella y siguen esperando, y las visitas
 * de ayer que nadie cerró.
 *
 * La ruta es pública porque Vercel no puede iniciar sesión en el panel, y por
 * eso está hecha para que llamarla de más no haga daño: el resumen lleva una
 * clave por día, así que la segunda llamada del mismo día no manda nada. Si
 * existe CRON_SECRET en el entorno, además se exige (Vercel la envía sola).
 */

const express = require('express');
const { obtenerSupabase } = require('../db');
const { avisarResumenDiario, avisarCierreDiario } = require('../services/avisos');
const { minutosDelDiaEnPeru } = require('../utils/fechas');

const router = express.Router();

function autorizado(req) {
  const secreto = (process.env.CRON_SECRET || '').trim();
  if (!secreto) return true;
  return req.headers.authorization === `Bearer ${secreto}`;
}

// Los dos mensajes del día comparten todo menos el contenido.
//
// GET /api/cron/diario  — 7:00 de Ica: lo que viene hoy
// GET /api/cron/cierre  — 18:30 de Ica: cómo quedó el día y lo de mañana
//
// Son dos y no uno porque el canal de WhatsApp se sostiene de que la dueña
// conteste: con un solo mensaje diario, un día sin responder la deja sin
// avisos. Con dos, contestar cualquiera alcanza.
//
// Cada uno tiene su franja horaria de Ica, y fuera de ella la ruta no manda
// nada. No es paranoia: la ruta es pública y contesta a cualquier GET o HEAD,
// y el 2 de diciembre una simple comprobación de que la ruta existía le mandó
// a la dueña el "cierre del día" a las 7:34 de la mañana. La clave por día
// evita el duplicado, pero no evita que salga a deshora. La franja es ancha
// porque Vercel dispara el cron en cualquier momento de su hora.
const MOMENTOS = {
  diario: { enviar: avisarResumenDiario, desde: 6, hasta: 12 },
  cierre: { enviar: avisarCierreDiario, desde: 17, hasta: 23 },
};

router.get('/:momento', async (req, res) => {
  const momento = MOMENTOS[req.params.momento];
  if (!momento) return res.status(404).json({ error: 'No existe.' });
  // Express atiende HEAD con el manejador de GET, y así fue como una
  // comprobación mandó un mensaje de verdad. Solo GET.
  if (req.method !== 'GET') return res.status(405).end();
  if (!autorizado(req)) return res.status(401).json({ error: 'No autorizado.' });

  const hora = Math.floor(minutosDelDiaEnPeru() / 60);
  if (hora < momento.desde || hora >= momento.hasta) {
    return res.json({ ok: true, enviado: false, fuera_de_hora: true });
  }
  const { enviar } = momento;

  try {
    const supabase = obtenerSupabase();
    const { data: config, error } = await supabase
      .from('configuracion_agencia').select('*').order('id').limit(1).single();
    if (error) throw error;

    const resultado = await enviar(config, { supabase });

    // Nada del contenido en la respuesta: la ruta es pública.
    res.json({
      ok: true,
      enviado: Boolean(resultado.entregado),
      repetido: Boolean(resultado.repetido),
      apagado: Boolean(resultado.apagado),
    });
  } catch (error) {
    console.error(`[Cron] Falló el mensaje de ${req.params.momento}:`, error.message);
    res.status(500).json({ error: 'No se pudo generar el resumen.' });
  }
});

module.exports = router;
