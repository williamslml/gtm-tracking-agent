const { normalizeWorkerOrigin } = require('./space-url.cjs');

const DEFAULT_DIRECTORY_URL = 'https://gtm-agent-directory.gtm-agent-cloudflare.workers.dev';
const RESPONSE_LIMIT = 64 * 1024;
const MAX_SPACES = 50;

/** Dirección del directorio: `https://`, o `http://` solo en este equipo para pruebas. */
function resolveDirectoryUrl(value = process.env.GTM_AGENT_DIRECTORY_URL) {
  const candidate = typeof value === 'string' && value.trim() ? value.trim() : DEFAULT_DIRECTORY_URL;
  let url;
  try { url = new URL(candidate); } catch { throw new Error('La dirección del directorio de cuentas no es válida.'); }
  const local = url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !local) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('La dirección del directorio de cuentas no es válida.');
  }
  return url.origin;
}

/**
 * Cliente del directorio de GTM Tracking Agent: dice en qué espacios está una cuenta. Solo
 * recibe el correo y una clave derivada de la contraseña; nunca la contraseña.
 */
function createAccountDirectory({ baseUrl = resolveDirectoryUrl(), fetchImpl = (...args) => fetch(...args) } = {}) {
  async function post(pathname, body) {
    let response;
    try {
      response = await fetchImpl(`${baseUrl}${pathname}`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
    } catch {
      return { ok: false, error: 'network_error' };
    }
    let data = null;
    if (response.status !== 204) {
      try {
        const text = await response.text();
        data = text.length <= RESPONSE_LIMIT ? JSON.parse(text) : null;
      } catch { data = null; }
    }
    if (response.status === 429) {
      const retryAfter = Number(data?.retryAfterSeconds ?? response.headers.get('retry-after'));
      return { ok: false, error: 'try_later', ...(Number.isFinite(retryAfter) && retryAfter > 0 ? { retryAfterSeconds: Math.ceil(retryAfter) } : {}) };
    }
    if (!response.ok) return { ok: false, error: 'network_error' };
    return { ok: true, data };
  }

  /** Espacios registrados para el correo y la clave. Lista vacía si no hay. */
  async function lookup({ email, dirKey }) {
    const result = await post('/v1/lookup', { email, dirKey });
    if (!result.ok) return result;
    if (!Array.isArray(result.data?.spaces)) return { ok: false, error: 'network_error' };
    const spaces = [];
    for (const item of result.data.spaces.slice(0, MAX_SPACES)) {
      try {
        spaces.push({ origin: normalizeWorkerOrigin(item?.origin), name: typeof item?.name === 'string' ? item.name.slice(0, 80) : '' });
      } catch { /* Se ignora una dirección que no es de un espacio. */ }
    }
    return { ok: true, spaces };
  }

  const register = ({ email, dirKey, origin, name }) =>
    post('/v1/register', { email, dirKey, origin: normalizeWorkerOrigin(origin), name: String(name ?? '').slice(0, 80) });
  const unregister = ({ email, dirKey, origin }) =>
    post('/v1/unregister', { email, dirKey, origin: normalizeWorkerOrigin(origin) });

  return Object.freeze({ lookup, register, unregister });
}

module.exports = { createAccountDirectory, resolveDirectoryUrl, DEFAULT_DIRECTORY_URL };
