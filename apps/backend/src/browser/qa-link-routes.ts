/**
 * Links de QA manual firmados (ver ARCHITECTURE.md 7.7/7.8 y
 * browser/qa-links.ts para el porqué de la firma).
 *
 * `POST /api/qa-links` — autenticada (`viewer`+ sobre la propiedad): la llama
 * el frontend cuando el humano pide "Abrir QA manual" sobre un item en
 * `manual_required`. Devuelve el link ya firmado; el frontend solo lo abre.
 *
 * `POST /api/qa-links/verify` — deliberadamente SIN sesión: la llama
 * `tracker-qa.js` corriendo en el sitio de un CLIENTE, antes de registrar
 * cualquier evento. Igual que `POST /api/element-picks/:id`, nunca la toca un
 * navegador directo (el backend es "solo-servidor"): la alcanza la ruta
 * pública del frontend server-to-server, sin cookie.
 *
 * El SDK no puede verificar la firma por su cuenta (es JS público: cualquier
 * clave embebida sería legible), así que la verificación real vive acá.
 *
 * En escritorio el SDK verifica contra el Worker del espacio (`POST /qa/verify`,
 * ver qa-links.ts y qa-space.ts), así que el link exige que la propiedad tenga
 * espacio asociado. `GET /api/qa/signing-key` (autenticada, solo escritorio)
 * devuelve la clave PÚBLICA de este equipo, que el proceso principal de
 * Electron registra en el espacio; la privada nunca sale del backend.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authorize } from '../lib/authorize.js';
import { checkRateLimit } from '../lib/rate-limit.js';
import { AppError } from '../lib/errors.js';
import { buildManualQaLink, isDesktopQaSigning, verifySignedPayload } from './qa-links.js';
import { getQaSigningKey } from './qa-signing-key.js';
import { qaSpaceOriginFor } from './qa-space.js';

/** Ruta pública (sin sesión) — ver la excepción explícita al gate en server.ts. */
export const QA_LINK_VERIFY_PATTERN = /^\/api\/qa-links\/verify$/;

const createQaLinkBodySchema = z
  .object({
    propertyAlias: z.string().min(1),
    baseUrl: z.string().url(),
    expectedEvent: z.string().min(1),
    eventConfig: z.record(z.string(), z.unknown()),
  })
  .strict();

const verifyQaLinkBodySchema = z
  .object({
    payload: z.record(z.string(), z.unknown()),
    signature: z.string().min(1),
  })
  .strict();

export function registerQaLinkRoutes(app: FastifyInstance): void {
  app.post<{ Body: unknown }>('/api/qa-links', async (request) => {
    const body = createQaLinkBodySchema.parse(request.body);
    await authorize(request, body.propertyAlias, 'viewer');
    if (isDesktopQaSigning()) await qaSpaceOriginFor(body.propertyAlias);

    const { link, expiresAt } = buildManualQaLink({
      baseUrl: body.baseUrl,
      expectedEvent: body.expectedEvent,
      eventConfig: body.eventConfig,
    });
    return { link, expiresAt: expiresAt.toISOString() };
  });

  app.get('/api/qa/signing-key', async () => {
    if (!isDesktopQaSigning()) {
      throw new AppError('VALIDATION_ERROR', 'La clave de firma de QA solo existe en la aplicación de escritorio.');
    }
    const { keyId, publicKey } = getQaSigningKey();
    return { keyId, publicKey };
  });

  app.post<{ Body: unknown }>('/api/qa-links/verify', async (request) => {
    const body = verifyQaLinkBodySchema.parse(request.body);
    checkRateLimit(`qa-link-verify:${request.ip}`, { max: 30, windowMs: 60_000 });

    // Nunca 4xx por una firma inválida: es una respuesta esperada (link
    // forjado o vencido), y el SDK solo necesita saber si puede actuar.
    return { valid: verifySignedPayload(body.payload, body.signature) };
  });
}
