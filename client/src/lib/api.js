const BASE_URL = '/api';
const CLAVE_TOKEN = 'agente_panel_token';

// ── Sesión ────────────────────────────────────────────────────────────────────

export function obtenerToken() {
  try { return localStorage.getItem(CLAVE_TOKEN); } catch { return null; }
}

export function guardarToken(token) {
  try {
    if (token) localStorage.setItem(CLAVE_TOKEN, token);
    else localStorage.removeItem(CLAVE_TOKEN);
  } catch { /* modo privado sin localStorage */ }
}

export function cerrarSesion() {
  guardarToken(null);
}

/** Se dispara cuando el backend responde 401: la UI vuelve al login. */
function notificarSesionExpirada() {
  guardarToken(null);
  window.dispatchEvent(new CustomEvent('agente:sesion-expirada'));
}

// ── Fetch con token ───────────────────────────────────────────────────────────

async function manejarRespuesta(res) {
  if (res.status === 401) {
    notificarSesionExpirada();
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Sesión expirada. Vuelve a ingresar.');
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Error ${res.status}: ${res.statusText}`);
  }
  return res.json();
}

function cabeceras(extra = {}) {
  const token = obtenerToken();
  return {
    ...extra,
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

async function pedir(ruta, opciones = {}) {
  const res = await fetch(`${BASE_URL}${ruta}`, {
    ...opciones,
    headers: cabeceras(opciones.headers),
  });
  return manejarRespuesta(res);
}

function pedirJSON(ruta, metodo, datos) {
  return pedir(ruta, {
    method: metodo,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(datos),
  });
}

// ── Autenticación ─────────────────────────────────────────────────────────────

export async function estadoAuth() {
  const res = await fetch(`${BASE_URL}/auth/estado`);
  return manejarRespuesta(res);
}

export async function iniciarSesion(password) {
  const res = await fetch(`${BASE_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }),
  });

  // El login no debe disparar "sesión expirada" ante una contraseña incorrecta
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Error ${res.status}`);
  }

  const data = await res.json();
  if (data.token) guardarToken(data.token);
  return data;
}

// ── Datos ─────────────────────────────────────────────────────────────────────

export const obtenerMensajes = () => pedir('/mensajes');
export const obtenerConversaciones = () => pedir('/mensajes/conversaciones');
export const obtenerConversacion = (numero) => pedir(`/mensajes/${encodeURIComponent(numero)}`);
export const obtenerVisitas = () => pedir('/visitas');
export const obtenerVisitasPorFecha = (fecha) => pedir(`/visitas/${fecha}`);
export const obtenerProyectos = () => pedir('/proyectos');
export const obtenerConfiguracion = () => pedir('/configuracion');

export const actualizarProyecto = ({ id, ...datos }) => pedirJSON(`/proyectos/${id}`, 'PUT', datos);
export const crearProyecto = (datos) => pedirJSON('/proyectos', 'POST', datos);
export const actualizarConfiguracion = (datos) => pedirJSON('/configuracion', 'PUT', datos);

export const obtenerDesarrolladoras = () => pedir('/desarrolladoras');
export const crearDesarrolladora = (datos) => pedirJSON('/desarrolladoras', 'POST', datos);
export const actualizarDesarrolladora = ({ id, ...datos }) => pedirJSON(`/desarrolladoras/${id}`, 'PUT', datos);

/** Pide un token de un solo uso para subir una imagen directo a Supabase Storage. */
export const pedirFirmaSubida = (datos) => pedirJSON('/archivos/firma', 'POST', datos);

// ── Aprendizaje ───────────────────────────────────────────────────────────────
// El modelo no aprende solo: lo que se acumula acá es lo que se le devuelve
// en el prompt de la siguiente conversación.

export const obtenerAnalisis = () => pedir('/aprendizaje/analisis');

/** Corre un análisis nuevo. Es lo único del panel que gasta dinero. */
export const analizarConversaciones = (desde = 0) => pedirJSON('/aprendizaje/analizar', 'POST', { desde });

export const obtenerCorrecciones = () => pedir('/aprendizaje/correcciones');
export const crearCorreccion = (datos) => pedirJSON('/aprendizaje/correcciones', 'POST', datos);
export const actualizarCorreccion = ({ id, ...datos }) => pedirJSON(`/aprendizaje/correcciones/${id}`, 'PUT', datos);

export const obtenerCompradores = () => pedir('/aprendizaje/compradores');

/**
 * El embudo y los leads que se enfriaron.
 *
 * Es lo único del panel que le dice a Pamela cuántos entraron y cuántos
 * llegaron a agendar: hasta ahora ese número no existía en ninguna pantalla.
 */
export const obtenerEmbudo = () => pedir('/embudo');

// El seguimiento automático: si está encendido, qué mandó y cuántos contestaron.
export const obtenerSeguimiento = () => pedir('/seguimiento');
export const guardarSeguimiento = (activo) => pedirJSON('/seguimiento', 'PUT', { activo });

// ── Avisos ────────────────────────────────────────────────────────────────────
// Lo que el agente le avisa a la dueña: visitas agendadas, clientes que piden
// hablar con ella, y el resumen de cada mañana. Con el resultado de cada canal,
// porque durante meses las alertas salieron y ninguna llegó.

export const obtenerAvisos = () => pedir('/avisos');
export const guardarPreferenciasAvisos = (datos) => pedirJSON('/avisos/preferencias', 'PUT', datos);
export const probarAvisos = () => pedirJSON('/avisos/probar', 'POST', {});
export const marcarAvisoAtendido = (id, atendido = true) => pedirJSON(`/avisos/${id}/atendido`, 'POST', { atendido });
