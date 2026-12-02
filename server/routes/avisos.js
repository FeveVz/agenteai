/**
 * Los avisos, vistos desde el panel.
 *
 * Tres cosas que la dueña no tenía y que le costaron dos visitas: ver qué
 * avisos salieron, saber si de verdad le llegaron, y poder probar el canal
 * sin esperar a que alguien agende.
 */

const express = require('express');
const { obtenerSupabase } = require('../db');
const {
  TIPOS, avisar, listarAvisos, marcarAtendido, estadoDeCanales, explicarResultado,
  leerPreferencias, serializarPreferencias, normalizarNumero,
} = require('../services/avisos');
const { parsearDestinatarios } = require('../services/email');

const router = express.Router();

async function leerConfig(supabase) {
  const { data, error } = await supabase.from('configuracion_agencia').select('*').order('id').limit(1).single();
  if (error) throw error;
  return data;
}

/** Cada aviso con el resultado de sus canales ya explicado. */
function paraElPanel(aviso) {
  return {
    ...aviso,
    canales: [
      aviso.por_whatsapp ? { canal: 'WhatsApp', ...explicarResultado('whatsapp', aviso.por_whatsapp) } : null,
      aviso.por_correo ? { canal: 'Correo', ...explicarResultado('correo', aviso.por_correo) } : null,
    ].filter(Boolean),
  };
}

// GET /api/avisos — la lista, el estado de los canales y las preferencias
router.get('/', async (req, res) => {
  try {
    const supabase = obtenerSupabase();
    const config = await leerConfig(supabase);

    const [avisos, estado] = await Promise.all([
      listarAvisos(supabase, { limite: 60 }),
      estadoDeCanales(supabase, config),
    ]);

    const sinEntregar = avisos.filter(a => a.urgente && !a.entregado && !a.atendido_en).length;
    const sinAtender = avisos.filter(a => a.urgente && !a.atendido_en && a.tipo !== 'visita_nueva').length;

    res.json({
      ok: true,
      avisos: avisos.map(paraElPanel),
      // Lo que tiene que saltar a la vista al abrir el panel.
      pendientes: { sin_entregar: sinEntregar, sin_atender: sinAtender },
      estado: {
        whatsapp: estado.whatsapp,
        correo: {
          ...estado.correo,
          explicacion: estado.correo.ultimo_resultado
            ? explicarResultado('correo', estado.correo.ultimo_resultado)
            : null,
        },
      },
      preferencias: leerPreferencias(config),
      tipos: Object.entries(TIPOS)
        .filter(([, def]) => def.apagable)
        .map(([id, def]) => ({ id, etiqueta: def.etiqueta })),
    });
  } catch (error) {
    console.error('[Avisos] Error al listar:', error.message);
    res.status(500).json({ error: 'No se pudieron cargar los avisos.' });
  }
});

// PUT /api/avisos/preferencias — a dónde avisar y qué avisos
router.put('/preferencias', async (req, res) => {
  try {
    const { whatsapp, compartir_numero: compartirNumero, activos, email_alertas: emailAlertas } = req.body || {};

    const numero = String(whatsapp == null ? '' : whatsapp).trim();
    if (numero && !normalizarNumero(numero)) {
      return res.status(400).json({ error: 'Ese número de WhatsApp no parece válido. Escríbelo con sus 9 dígitos, por ejemplo 960 912 186.' });
    }

    const supabase = obtenerSupabase();
    const config = await leerConfig(supabase);

    // Se parte de lo que ya hay guardado: esta pantalla no conoce todas las
    // preferencias, y armar el JSON de cero borraba las que no manda.
    const actualizacion = {
      webhook_url: serializarPreferencias({
        ...leerPreferencias(config),
        whatsapp: numero,
        compartir_numero: compartirNumero,
        activos,
      }),
      actualizado_en: new Date().toISOString(),
    };

    if (emailAlertas !== undefined) {
      const texto = String(emailAlertas || '').trim();
      if (texto && parsearDestinatarios(texto).length === 0) {
        return res.status(400).json({ error: 'Ese correo no parece válido.' });
      }
      actualizacion.email_alertas = texto;
    }

    const { error } = await supabase.from('configuracion_agencia').update(actualizacion).eq('id', config.id);
    if (error) throw error;

    res.json({ ok: true, preferencias: leerPreferencias({ ...config, ...actualizacion }) });
  } catch (error) {
    console.error('[Avisos] Error al guardar preferencias:', error.message);
    res.status(500).json({ error: 'No se pudieron guardar las preferencias.' });
  }
});

// POST /api/avisos/probar — manda un aviso de prueba y dice qué pasó
router.post('/probar', async (req, res) => {
  try {
    const supabase = obtenerSupabase();
    const config = await leerConfig(supabase);

    const resultado = await avisar('prueba', {
      titulo: 'Aviso de prueba',
      cuerpo: 'Si estás leyendo esto, los avisos del agente te están llegando por este canal. '
        + 'Así te va a avisar cuando alguien agende una visita o pida hablar contigo.',
    }, config, { supabase });

    res.json({
      ok: true,
      entregado: Boolean(resultado.entregado),
      canales: [
        { canal: 'WhatsApp', ...explicarResultado('whatsapp', resultado.por_whatsapp) },
        { canal: 'Correo', ...explicarResultado('correo', resultado.por_correo) },
      ],
    });
  } catch (error) {
    console.error('[Avisos] Error en la prueba:', error.message);
    res.status(500).json({ error: 'No se pudo mandar el aviso de prueba.' });
  }
});

// POST /api/avisos/:id/atendido — ya me ocupé de este
router.post('/:id/atendido', async (req, res) => {
  try {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isFinite(id)) return res.status(400).json({ error: 'Aviso inválido.' });

    const atendido = !(req.body && req.body.atendido === false);
    const ok = await marcarAtendido(obtenerSupabase(), id, atendido);
    if (!ok) return res.status(404).json({ error: 'No encontré ese aviso.' });

    res.json({ ok: true });
  } catch (error) {
    console.error('[Avisos] Error al marcar atendido:', error.message);
    res.status(500).json({ error: 'No se pudo actualizar el aviso.' });
  }
});

module.exports = router;
