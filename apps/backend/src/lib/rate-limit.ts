/**
 * Rate limit mínimo en memoria — sin dependencia nueva a propósito (auditoría
 * de seguridad: solo hacía falta cerrar el hueco de un endpoint puntual, no
 * traer un plugin para todo el servidor). Ventana deslizante por `key`
 * (normalmente `userId` de la sesión, nunca IP sola — ver uso en
 * ai/model-config-routes.ts). No sobrevive un reinicio del proceso ni se
 * comparte entre instancias — suficiente para un solo proceso Fastify
 * (ver DEVELOPMENT.md); si el backend corre multi-instancia en el futuro,
 * esto necesita moverse a un store compartido (Redis) en vez de este Map.
 */
import { AppError } from './errors.js';

interface Bucket {
  count: number;
  windowStartedAt: number;
}

const buckets = new Map<string, Bucket>();

/**
 * Techo del Map: claves de endpoints que usan IP (`element-pick-submit`,
 * `qa-link-verify`) tienen un valor controlable por el cliente
 * (`x-forwarded-for`), así que sin purga el Map crecía indefinidamente y se
 * volvía un DoS de memoria (hallazgo real de auditoría, 2026-09-18). Al pasar
 * el umbral se tiran los buckets ya vencidos; si aun así sigue lleno (todos
 * vigentes), se descarta el más viejo.
 */
const MAX_BUCKETS = 10_000;

function purgeExpired(now: number, windowMs: number): void {
  for (const [key, bucket] of buckets) {
    if (now - bucket.windowStartedAt >= windowMs) buckets.delete(key);
  }
}

/**
 * Lanza `AppError('RATE_LIMITED', ...)` si `key` ya hizo `max` o más llamadas
 * dentro de los últimos `windowMs`. Ventana fija (no deslizante en el sentido
 * estricto): al vencer el `windowMs` desde el primer hit, el contador se
 * reinicia — simple y suficiente para frenar un abuso en bulk, no para
 * facturación exacta.
 */
export function checkRateLimit(key: string, options: { max: number; windowMs: number }): void {
  const now = Date.now();
  const bucket = buckets.get(key);

  if (!bucket || now - bucket.windowStartedAt >= options.windowMs) {
    if (buckets.size >= MAX_BUCKETS) {
      purgeExpired(now, options.windowMs);
      if (buckets.size >= MAX_BUCKETS) {
        const oldestKey = buckets.keys().next().value;
        if (oldestKey !== undefined) buckets.delete(oldestKey);
      }
    }
    buckets.set(key, { count: 1, windowStartedAt: now });
    return;
  }

  if (bucket.count >= options.max) {
    const retryAfterSeconds = Math.ceil((bucket.windowStartedAt + options.windowMs - now) / 1000);
    throw new AppError(
      'RATE_LIMITED',
      `Demasiados intentos. Espera ${retryAfterSeconds} segundos e inténtalo nuevamente.`
    );
  }

  bucket.count += 1;
}
