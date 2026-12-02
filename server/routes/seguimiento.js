/**
 * El seguimiento automático, visto desde el panel.
 *
 * El agente le escribe por su cuenta a clientes que se quedaron en silencio.
 * Es lo único que hace sin que nadie le haya escrito primero, así que la
 * dueña tiene que poder hacer tres cosas: leer exactamente qué mandó, ver si
 * sirve (cuántos contestaron), y apagarlo con un clic.
 */

const express = require('express');
const { obtenerSupabase } = require('../db');
const { leerPreferencias, serializarPreferencias } = require('../services/avisos');
const {
  estadisticas, TEXTO_DE_LA_PLANTILLA, HORAS_DE_SILENCIO, MAXIMO_POR_SEMANA,
} = require('../services/seguimiento');

const router = express.Router();

async function leerConfig(supabase) {
  const { data, error } = await supabase.from('configuracion_agencia').select('*').order('id').limit(1).single();
  if (error) throw error;
  return data;
}

// GET /api/seguimiento — si está encendido, qué mandó y cuántos contestaron
router.get('/', async (req, res) => {
  try {
    const supabase = obtenerSupabase();
    const [config, numeros] = await Promise.all([leerConfig(supabase), estadisticas(supabase, 14)]);

    res.json({
      ok: true,
      activo: leerPreferencias(config).seguimiento_automatico !== false,
      ...numeros,
      reglas: {
        horas_de_silencio: HORAS_DE_SILENCIO,
        maximo_por_semana: MAXIMO_POR_SEMANA,
        corridas: ['10:00', '14:00', '18:00'],
      },
      // Para los que escribieron hace más de 24 horas hace falta una
      // plantilla aprobada por Meta. El panel dice si está puesta.
      plantilla: {
        configurada: Boolean((process.env.TWILIO_PLANTILLA_SEGUIMIENTO || '').trim()),
        texto: TEXTO_DE_LA_PLANTILLA,
      },
    });
  } catch (error) {
    console.error('[Seguimiento] Error al leer:', error.message);
    res.status(500).json({ error: 'No se pudo cargar el seguimiento.' });
  }
});

// PUT /api/seguimiento — encenderlo o apagarlo
router.put('/', async (req, res) => {
  try {
    const activo = !(req.body && req.body.activo === false);

    const supabase = obtenerSupabase();
    const config = await leerConfig(supabase);

    const { error } = await supabase.from('configuracion_agencia').update({
      webhook_url: serializarPreferencias({ ...leerPreferencias(config), seguimiento_automatico: activo }),
      actualizado_en: new Date().toISOString(),
    }).eq('id', config.id);
    if (error) throw error;

    res.json({ ok: true, activo });
  } catch (error) {
    console.error('[Seguimiento] Error al guardar:', error.message);
    res.status(500).json({ error: 'No se pudo guardar el cambio.' });
  }
});

module.exports = router;
