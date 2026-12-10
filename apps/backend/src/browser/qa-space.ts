/**
 * Worker del espacio como verificador público y buzón de los enlaces de QA en escritorio (ARCHITECTURE.md 7.9 y 7.10).
 *
 * El backend de escritorio corre en `127.0.0.1`: ni el SDK en el sitio de un cliente puede verificar contra él ni
 * el panel de selección visual puede mandarle su resultado. Las dos cosas las atiende el Worker del espacio que
 * sirve el SDK de la propiedad (`gtm_properties.sdk_origin`, ver `gtm/sdk-origin.ts`):
 *
 * - `POST <origen>/qa/verify` y `POST <origen>/qa/picks/:id` los llama el SDK.
 * - `GET <origen>/qa/picks/:id` lo llama este backend, firmado con la misma clave que creó el enlace
 *   (`qa-signing-key.ts`), mientras la selección siga pendiente.
 */
import { z } from 'zod';
import { getProperty } from '../gtm/property-registry.js';
import { parseSpaceOrigin } from '../gtm/sdk-origin.js';
import { AppError } from '../lib/errors.js';
import { getQaSigningKey, signWithQaKey } from './qa-signing-key.js';

export const QA_KEY_HEADER = 'x-gtm-agent-qa-key';
export const QA_TIMESTAMP_HEADER = 'x-gtm-agent-qa-timestamp';
export const QA_SIGNATURE_HEADER = 'x-gtm-agent-qa-signature';

const FETCH_TIMEOUT_MS = 8_000;
/** Resultado (64 KB) más una captura (1,9 MB) y el sobre JSON. */
const MAX_RESPONSE_BYTES = 2_500_000;

/** Origen del Worker del espacio de la propiedad, o un error claro si la propiedad todavía no tiene espacio. */
export async function qaSpaceOriginFor(propertyAlias: string): Promise<string> {
  const property = await getProperty(propertyAlias);
  const origin = parseSpaceOrigin(property.sdkOrigin);
  if (!origin) {
    throw new AppError(
      'CONFIG_ERROR',
      'Esta propiedad todavía no está asociada al SDK de un espacio. Asóciala desde el detalle de la propiedad y vuelve a intentarlo.'
    );
  }
  return origin;
}

const spacePickSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('pending') }).passthrough(),
  z.object({
    status: z.literal('fulfilled'),
    result: z.record(z.string(), z.unknown()),
    screenshot: z.string().max(2_750_000).nullable().optional(),
  }),
]);

export type SpacePick = { status: 'pending' } | { status: 'fulfilled'; result: Record<string, unknown>; screenshot: string | null };

async function readBounded(response: Response): Promise<string | null> {
  if (Number(response.headers.get('content-length') ?? 0) > MAX_RESPONSE_BYTES || !response.body) return null;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Lee la selección del Worker del espacio. Solo `https`, con tiempo máximo, sin redirecciones y con respuesta
 * acotada. Lanza `EXTERNAL_SERVICE_ERROR` si el Worker no responde algo válido; quien llama decide si lo ignora.
 */
export async function fetchSpacePick(origin: string, pickId: string): Promise<SpacePick> {
  const base = parseSpaceOrigin(origin);
  if (!base) throw new AppError('CONFIG_ERROR', 'La dirección del espacio no es válida.');
  const path = `/qa/picks/${encodeURIComponent(pickId)}`;
  const url = new URL(path, base);
  if (url.origin !== base || url.protocol !== 'https:') throw new AppError('CONFIG_ERROR', 'La dirección del espacio no es válida.');

  const timestamp = String(Date.now());
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: {
        [QA_KEY_HEADER]: getQaSigningKey().keyId,
        [QA_TIMESTAMP_HEADER]: timestamp,
        [QA_SIGNATURE_HEADER]: signWithQaKey(`GET ${path}\n${timestamp}`),
      },
    });
  } catch {
    throw new AppError('EXTERNAL_SERVICE_ERROR', 'No se pudo consultar el espacio por la selección.');
  }
  const text = await readBounded(response).catch(() => null);
  if (!response.ok || text === null) {
    throw new AppError('EXTERNAL_SERVICE_ERROR', 'El espacio no respondió la selección.');
  }
  let parsed: z.infer<typeof spacePickSchema>;
  try {
    parsed = spacePickSchema.parse(JSON.parse(text));
  } catch {
    throw new AppError('EXTERNAL_SERVICE_ERROR', 'El espacio respondió la selección en un formato inesperado.');
  }
  if (parsed.status === 'pending') return { status: 'pending' };
  return { status: 'fulfilled', result: parsed.result, screenshot: parsed.screenshot ?? null };
}
