const { normalizeWorkerOrigin } = require('./space-url.cjs');

const RESPONSE_LIMIT = 8 * 1024 * 1024;

async function boundedJson(response) {
  if (Number(response.headers.get('content-length') ?? 0) > RESPONSE_LIMIT || !response.body) return null;
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > RESPONSE_LIMIT) { await reader.cancel(); return null; }
      chunks.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
  try { return JSON.parse(Buffer.concat(chunks, length).toString('utf8')); } catch { return null; }
}

/**
 * Transporte firmado hacia el Worker de un espacio. De uso exclusivo del proceso
 * principal: cada llamada decide su método y ruta, nunca los recibe del renderer.
 */
const PROOF_HEADER = 'X-GTM-Agent-Proof';
/** Encabezado de los servicios anteriores a la versión 6 (nombre anterior del producto). */
const LEGACY_PROOF_HEADER = 'X-Relay-Proof';

function createSpaceClient({ proofKeys, fetchImpl = (...args) => fetch(...args) }) {
  // Espacios que todavía no se actualizan a la versión 6: se les habla en el formato anterior
  // hasta que se actualicen (ventana de compatibilidad de una versión, docs/SECURITY.md §28).
  const legacyOrigins = new Set();

  async function send({ accountId, target, url, method, bytes, legacy }) {
    const proof = proofKeys.createRequestProof(accountId, target, url.href, method, bytes, { legacy });
    return fetchImpl(url.href, {
      method, redirect: 'error', signal: AbortSignal.timeout(30000),
      headers: { [legacy ? LEGACY_PROOF_HEADER : PROOF_HEADER]: proof, ...(bytes.length ? { 'Content-Type': 'application/json' } : {}) },
      ...(bytes.length ? { body: bytes } : {}),
    });
  }

  async function request({ accountId, origin, method, path, body = null }) {
    const target = normalizeWorkerOrigin(origin);
    if (typeof path !== 'string' || !path.startsWith('/v1/') || path.length > 2048 ||
        !['GET', 'POST', 'PUT', 'DELETE'].includes(method)) throw new Error('Solicitud inválida.');
    const url = new URL(path, target);
    if (url.origin !== target || url.hash) throw new Error('Solicitud inválida.');
    const bytes = body === null ? Buffer.alloc(0) : Buffer.from(JSON.stringify(body), 'utf8');
    if (method === 'GET' && bytes.length) throw new Error('Solicitud inválida.');
    let response;
    try {
      const legacy = legacyOrigins.has(target);
      response = await send({ accountId, target, url, method, bytes, legacy });
      // Un servicio de la otra versión rechaza la prueba sin mirarla: se reintenta una vez en el otro formato
      // y se recuerda el que funcionó (también cuando el espacio se actualiza con la app abierta).
      // Cada prueba lleva su propio `jti`, así que el reintento no es una repetición.
      if (response.status === 401) {
        const retry = await send({ accountId, target, url, method, bytes, legacy: !legacy });
        if (retry.status !== 401) {
          try { await response.body?.cancel(); } catch { /* Ya no se lee. */ }
          if (legacy) legacyOrigins.delete(target); else legacyOrigins.add(target);
          response = retry;
        } else {
          try { await retry.body?.cancel(); } catch { /* Ya no se lee. */ }
        }
      }
    } catch {
      return { ok: false, status: 0, error: 'network_error' };
    }
    if (response.status === 204) return { ok: true, status: 204, data: null };
    const data = await boundedJson(response);
    if (data === null) return { ok: false, status: response.status, error: 'invalid_response' };
    if (!response.ok) {
      const error = typeof data.error === 'string' && /^[a-z0-9_]{1,80}$/.test(data.error) ? data.error : 'request_failed';
      const retryAfter = Number(data.retryAfterSeconds);
      return { ok: false, status: response.status, error,
        ...(error === 'try_later' && Number.isInteger(retryAfter) && retryAfter > 0 ? { retryAfterSeconds: Math.min(retryAfter, 86400) } : {}) };
    }
    return { ok: true, status: response.status, data };
  }

  return Object.freeze({ request });
}

module.exports = { createSpaceClient };
