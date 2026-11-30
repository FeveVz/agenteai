/**
 * Lo que corre solo, una vez al día.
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
const { avisarResumenDiario } = require('../services/avisos');

const router = express.Router();

function autorizado(req) {
  const secreto = (process.env.CRON_SECRET || '').trim();
  if (!secreto) return true;
  return req.headers.authorization === `Bearer ${secreto}`;
}

// GET /api/cron/diario
router.get('/diario', async (req, res) => {
  if (!autorizado(req)) return res.status(401).json({ error: 'No autorizado.' });

  try {
    const supabase = obtenerSupabase();
    const { data: config, error } = await supabase
      .from('configuracion_agencia').select('*').order('id').limit(1).single();
    if (error) throw error;

    const resultado = await avisarResumenDiario(config, { supabase });

    // Nada del contenido en la respuesta: la ruta es pública.
    res.json({
      ok: true,
      enviado: Boolean(resultado.entregado),
      repetido: Boolean(resultado.repetido),
      apagado: Boolean(resultado.apagado),
    });
  } catch (error) {
    console.error('[Cron] Falló el resumen diario:', error.message);
    res.status(500).json({ error: 'No se pudo generar el resumen.' });
  }
});

module.exports = router;
