/**
 * Asociación de una propiedad con el espacio que sirve su SDK de tracking.
 *
 * Cada espacio sirve el SDK desde su propio Worker (`gtm/sdk-origin.ts`). La propiedad guarda el origen de ese
 * Worker, y el único camino para escribirlo es una atestación firmada por el proceso principal de Electron
 * (`lib/desktop-token.ts`, `verifySpaceAttestation`) para un espacio que la persona tiene en este equipo:
 *
 * - Se manda en el encabezado `x-gtm-agent-space-attestation`, junto con el token de sesión de siempre.
 * - Tiene otro tipo de token que la sesión (una no sirve como la otra), vence en 10 minutos como máximo y es del
 *   mismo correo que la sesión.
 * - Nunca llega por el cuerpo, por un parámetro ni por una herramienta del modelo.
 *
 * Cambiar el origen de una propiedad ya instalada no publica nada: el tag del SDK se vuelve a escribir en el
 * workspace y sale por Aprobación, como cualquier otro cambio del tag (`ensureTrackingSdkInstalled`).
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { authorize } from '../lib/authorize.js';
import { isDesktopAuthEnabled } from '../lib/desktop-auth.js';
import { verifySpaceAttestation } from '../lib/desktop-token.js';
import { AppError } from '../lib/errors.js';
import { getProperty, setPropertySdkOrigin } from './property-registry.js';
import { normalizeSpaceOrigin } from './sdk-origin.js';

export const SPACE_ATTESTATION_HEADER = 'x-gtm-agent-space-attestation';

/**
 * Origen del espacio atestiguado en la petición, o `null` si no trae atestación. Una atestación inválida, de
 * otra persona o fuera del modo de escritorio es un error, no un «sin espacio».
 */
export async function readSpaceAttestation(request: FastifyRequest, sessionEmail: string): Promise<string | null> {
  const header = request.headers[SPACE_ATTESTATION_HEADER];
  if (header === undefined) return null;
  if (typeof header !== 'string' || !isDesktopAuthEnabled()) {
    throw new AppError('UNAUTHORIZED', 'No se pudo comprobar el espacio. Inicia sesión nuevamente.');
  }
  const attestation = await verifySpaceAttestation(header);
  if (attestation.email !== sessionEmail.trim().toLowerCase()) {
    throw new AppError('UNAUTHORIZED', 'No se pudo comprobar el espacio. Inicia sesión nuevamente.');
  }
  return normalizeSpaceOrigin(attestation.spaceOrigin);
}

export function registerSdkSpaceRoutes(app: FastifyInstance): void {
  /**
   * Asocia la propiedad al espacio atestiguado. `admin` de la propiedad: lo que se asocia es de dónde carga el SDK
   * un sitio de un cliente, igual de sensible que conectar la propiedad.
   */
  app.put<{ Params: { propertyAlias: string } }>('/api/properties/:propertyAlias/sdk-space', async (request) => {
    const { propertyAlias } = request.params;
    const session = await authorize(request, propertyAlias, 'admin');
    const origin = await readSpaceAttestation(request, session.email);
    if (!origin) {
      throw new AppError('VALIDATION_ERROR', 'Elige el espacio que sirve el SDK de esta propiedad.');
    }
    const before = await getProperty(propertyAlias);
    await setPropertySdkOrigin(propertyAlias, origin);
    return { sdkOrigin: origin, changed: before.sdkOrigin !== origin };
  });
}
