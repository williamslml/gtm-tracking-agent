/**
 * Selección visual asistida (ver ARCHITECTURE.md, junto a QA manual).
 *
 * `GET /api/element-picks/:id` — autenticada, para el polling del propio
 * frontend del chat (nuestra propia sesión, `viewer`+ sobre la propiedad).
 *
 * `POST /api/element-picks/:id` — deliberadamente SIN sesión. La llama el
 * panel de `sdk/tracking-sdk.js`, corriendo en el sitio de un CLIENTE — pero
 * como el backend Fastify es "solo-servidor" (`BACKEND_URL`, ver
 * ENVIRONMENT.md, nunca expuesto directo a internet), ese panel en realidad
 * le pega a una ruta pública nueva del FRONTEND
 * (`apps/frontend/app/api/element-picks/[id]/route.ts`), que reenvía acá
 * server-to-server sin cookie — esta ruta nunca la toca un navegador de
 * verdad directamente. Sigue sin sesión a propósito (el token en sí es la
 * única autorización, mismo criterio que un link de recuperación de
 * contraseña) — ver la excepción explícita al gate global de sesión en
 * server.ts. `checkRateLimit` usa el IP real del cliente final (reenviado
 * por el proxy del frontend en `x-forwarded-for`), no el del propio
 * servidor de Next.js.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { authorize } from '../lib/authorize.js';
import { checkRateLimit } from '../lib/rate-limit.js';
import { AppError } from '../lib/errors.js';
import { consumeElementPick, getElementPick, syncElementPickFromSpace } from './element-picks.js';

export const ELEMENT_PICK_SUBMIT_PATTERN = /^\/api\/element-picks\/[^/]+$/;

// El shape exacto de `result` lo termina de definir la Parte 5 (el panel del
// SDK) — acá solo se acota el tamaño/forma general para no aceptar HTML
// crudo ni un payload arbitrariamente grande. `bodyLimit` de la ruta (ver
// abajo) es la defensa real contra un payload gigante; esto es la forma.
// `screenshot` solo lo manda el panel cuando purpose es 'discover' (ver
// startSectionPicker en sdk/tracking-sdk.js) — base64 de una captura
// recortada, tope generoso (~2MB decodificado) para no aceptar algo
// arbitrariamente grande; el `bodyLimit` de la ruta (abajo) es la defensa
// real contra un payload gigante.
const submitPickBodySchema = z
  .object({
    result: z.record(z.string(), z.unknown()),
    screenshot: z.string().max(2_750_000).optional(),
  })
  .strict();

function clientIp(request: FastifyRequest): string {
  const forwarded = request.headers['x-forwarded-for'];
  const first = Array.isArray(forwarded) ? forwarded[0] : forwarded?.split(',')[0];
  return first?.trim() || request.ip;
}

export function registerElementPickRoutes(app: FastifyInstance): void {

  app.get<{ Params: { id: string } }>('/api/element-picks/:id', async (request) => {
    const stored = await getElementPick(request.params.id);
    await authorize(request, stored.propertyAlias, 'viewer');
    // En escritorio, mientras siga pendiente, se busca en el Worker del espacio (después de autorizar).
    const pick = await syncElementPickFromSpace(stored);
    return { status: pick.status, result: pick.result };
  });

  app.post<{ Params: { id: string }; Body: unknown }>(
    '/api/element-picks/:id',
    // 3MB en vez de los 20KB originales: el modo 'discover' puede traer un
    // screenshot adjunto (ver submitPickBodySchema); 'validate' nunca lo
    // manda pero comparte la misma ruta.
    { bodyLimit: 3 * 1024 * 1024 },
    async (request) => {
      checkRateLimit(`element-pick-submit:${clientIp(request)}`, { max: 10, windowMs: 60_000 });
      const body = submitPickBodySchema.parse(request.body);

      const consumed = await consumeElementPick(request.params.id, body.result, body.screenshot);
      if (!consumed) {
        throw new AppError('VALIDATION_ERROR', 'Esta selección ya no está disponible (se usó o venció).');
      }
      return { recorded: true };
    }
  );
}
