const { formatearFechaCompleta } = require('../utils/fechas');

// Envío vía Resend (API REST, sin dependencias). Con RESEND_API_KEY alcanza.
const API_RESEND = 'https://api.resend.com/emails';

/** Casilla por defecto: el dominio de pruebas de Resend, que no requiere verificar nada. */
const CORREO_POR_DEFECTO = 'onboarding@resend.dev';

/**
 * Arma la cabecera From.
 *
 * El nombre sale de la configuración que carga cada clienta, así que puede
 * traer comas o puntos ("Barrios & Asociados, S.A.C."). Sin comillar, la coma
 * se lee como separador de direcciones y Resend rechaza el envío con un 422.
 * Comillamos siempre: es válido para cualquier display-name y evita tener que
 * enumerar los caracteres especiales del RFC 5322.
 */
function construirRemitente(nombreEmpresa) {
  if (process.env.RESEND_FROM) return process.env.RESEND_FROM;

  const nombre = String(nombreEmpresa == null ? '' : nombreEmpresa)
    .replace(/[\r\n]+/g, ' ') // un salto de línea acá sería inyección de cabeceras
    .trim();

  if (!nombre) return CORREO_POR_DEFECTO;

  return `"${nombre.replace(/["\\]/g, '\\$&')}" <${CORREO_POR_DEFECTO}>`;
}

function estaConfigurado() {
  return Boolean(process.env.RESEND_API_KEY);
}

/** "a@x.com, b@y.com" → ['a@x.com', 'b@y.com'], descartando lo que no sea un email. */
function parsearDestinatarios(texto) {
  if (!texto) return [];
  return String(texto)
    .split(/[,;\n]/)
    .map(e => e.trim())
    .filter(e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e));
}

function escapar(txt) {
  return String(txt == null ? '' : txt)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/**
 * Separa el punto de recojo del resto de la nota.
 *
 * Las notas se arman con " · " entre partes, y el recojo viene marcado como
 * "RECOGER EN: <lugar>" desde el calendario web y desde el agente.
 */
function separarRecojo(notas) {
  const partes = String(notas == null ? '' : notas).split(' · ').map(p => p.trim()).filter(Boolean);
  const marcada = partes.find(p => /^RECOGER EN:/i.test(p));

  return {
    recojo: marcada ? marcada.replace(/^RECOGER EN:\s*/i, '').trim() : null,
    resto: partes.filter(p => p !== marcada).join(' · ') || null,
  };
}

function construirHtml({ nombre, telefono, proyecto, fechaLegible, notas, origen, empresa }) {
  // El recojo sale de las notas y se muestra aparte, resaltado. Una visita
  // confirmada a la que nadie pasa a recoger es una visita perdida, y es lo
  // más caro que produce todo este programa: no puede ir diluido en un campo
  // de texto libre junto a "vamos 2 personas".
  const { recojo, resto } = separarRecojo(notas);

  const filas = [
    ['Cliente', escapar(nombre)],
    ['Teléfono', `<a href="https://wa.me/${escapar(String(telefono).replace(/\D/g, ''))}" style="color:#F5851F;text-decoration:none">${escapar(telefono)}</a>`],
    ['Proyecto', escapar(proyecto)],
    ['Fecha y hora', escapar(fechaLegible)],
    recojo ? ['Movilidad', `<strong style="color:#F5851F">Recoger en ${escapar(recojo)}</strong>`] : null,
    resto ? ['Notas', escapar(resto)] : null,
    ['Agendada desde', origen === 'link' ? 'El calendario web' : 'La conversación de WhatsApp'],
  ].filter(Boolean);

  return `<!doctype html>
<html><body style="margin:0;padding:24px;background:#f5f5f5;font-family:system-ui,-apple-system,'Segoe UI',sans-serif">
  <div style="max-width:520px;margin:0 auto;background:#fff;border-radius:16px;overflow:hidden;border:1px solid #e5e5e5">
    <div style="background:#000;padding:20px 24px">
      <span style="color:#fff;font-size:18px;font-weight:700;letter-spacing:-0.5px">${escapar(empresa || 'Nueva visita')}</span>
      <span style="display:inline-block;width:7px;height:7px;background:#F5851F;border-radius:2px;margin-left:6px;vertical-align:middle"></span>
      <p style="color:#999;font-size:12px;margin:4px 0 0">Nueva visita agendada</p>
    </div>
    <table style="width:100%;border-collapse:collapse">
      ${filas.map(([k, v]) => `
      <tr>
        <td style="padding:12px 24px;color:#888;font-size:13px;border-bottom:1px solid #f0f0f0;width:130px;vertical-align:top">${k}</td>
        <td style="padding:12px 24px;color:#1a1a1a;font-size:14px;border-bottom:1px solid #f0f0f0;font-weight:500">${v}</td>
      </tr>`).join('')}
    </table>
    <div style="padding:18px 24px;background:#fafafa">
      <p style="margin:0;color:#888;font-size:12px;line-height:1.5">
        La asesora virtual agendó esta visita automáticamente. Puedes verla en el panel, pestaña Visitas.
      </p>
    </div>
  </div>
</body></html>`;
}

/**
 * Por qué Resend rechazó el envío, en palabras que sirvan para arreglarlo.
 *
 * El caso que importa es el del dominio de pruebas. Con el remitente
 * onboarding@resend.dev, Resend SOLO entrega a la casilla dueña de la cuenta
 * y contesta 403 a todo lo demás. Eso fue lo que pasó acá desde el primer día:
 * la cuenta es de una persona y las alertas iban a otra, así que ni una sola
 * alerta de visita llegó nunca. Nadie lo vio porque el motivo quedaba en un
 * log que se borra a la hora, y el chequeo de salud decía "alertas_email:
 * true" con solo encontrar la clave.
 */
function explicarRechazo(estado, detalle) {
  const texto = String(detalle || '');
  const pruebas = texto.match(/only send testing emails to your own email address \(([^)]+)\)/i);
  if (estado === 403 && pruebas) return `solo_entrega_a:${pruebas[1]}`;
  return `http_${estado}`;
}

/**
 * Manda un correo por Resend y devuelve qué pasó. Nunca lanza.
 *
 * @returns {Promise<{enviado: boolean, motivo?: string}>}
 */
async function enviarCorreo({ asunto, html }, config) {
  const destinatarios = parsearDestinatarios(config && config.email_alertas);

  if (destinatarios.length === 0) return { enviado: false, motivo: 'sin_destinatarios' };
  if (!estaConfigurado()) {
    console.warn('[Email] Hay destinatarios configurados pero falta RESEND_API_KEY: no se envió.');
    return { enviado: false, motivo: 'sin_api_key' };
  }

  try {
    const respuesta = await fetch(API_RESEND, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: construirRemitente(config && config.nombre_agencia),
        to: destinatarios,
        subject: asunto,
        html,
      }),
    });

    if (!respuesta.ok) {
      const detalle = await respuesta.text().catch(() => '');
      console.error(`[Email] Resend respondió ${respuesta.status}: ${detalle.slice(0, 200)}`);
      return { enviado: false, motivo: explicarRechazo(respuesta.status, detalle) };
    }

    console.log(`[Email] Enviado a ${destinatarios.join(', ')}: ${asunto}`);
    return { enviado: true };
  } catch (error) {
    console.error('[Email] No se pudo enviar:', error.message);
    return { enviado: false, motivo: 'error_de_red' };
  }
}

/** Un aviso cualquiera, con el mismo marco que la alerta de visita. */
function construirHtmlAviso({ titulo, cuerpo, empresa }) {
  const parrafos = String(cuerpo || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean)
    .map(l => `<p style="margin:0 0 10px;color:#1a1a1a;font-size:14px;line-height:1.5">${
      escapar(l).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" style="color:#F5851F">$1</a>')
    }</p>`).join('');

  return `<!doctype html>
<html><body style="margin:0;padding:24px;background:#f5f5f5;font-family:system-ui,-apple-system,'Segoe UI',sans-serif">
  <div style="max-width:520px;margin:0 auto;background:#fff;border-radius:16px;overflow:hidden;border:1px solid #e5e5e5">
    <div style="background:#000;padding:20px 24px">
      <span style="color:#fff;font-size:18px;font-weight:700;letter-spacing:-0.5px">${escapar(empresa || 'Aviso')}</span>
      <span style="display:inline-block;width:7px;height:7px;background:#F5851F;border-radius:2px;margin-left:6px;vertical-align:middle"></span>
      <p style="color:#999;font-size:12px;margin:4px 0 0">${escapar(titulo)}</p>
    </div>
    <div style="padding:20px 24px">${parrafos}</div>
  </div>
</body></html>`;
}

/**
 * Avisa por correo que se agendó una visita.
 *
 * Nunca lanza: si el correo falla, la visita ya quedó guardada y no tiene
 * sentido romper el flujo del cliente por un aviso interno.
 *
 * @returns {Promise<{enviado: boolean, motivo?: string}>}
 */
async function enviarAlertaVisita(visita, config) {
  const fechaLegible = formatearFechaCompleta(visita.fecha_visita);

  return enviarCorreo({
    asunto: `Nueva visita: ${visita.proyecto_interes} — ${fechaLegible}`,
    html: construirHtml({
      nombre: visita.nombre_cliente,
      telefono: visita.numero_telefono,
      proyecto: visita.proyecto_interes,
      fechaLegible,
      notas: visita.notas,
      origen: visita.origen,
      empresa: config && config.nombre_agencia,
    }),
  }, config);
}

module.exports = {
  enviarAlertaVisita,
  enviarCorreo,
  explicarRechazo,
  construirHtmlAviso,
  estaConfigurado,
  parsearDestinatarios,
  construirRemitente,
  separarRecojo,
  construirHtml,
};
