/**
 * De dónde carga cada propiedad el SDK de tracking (`window.tracker`).
 *
 * No hay un SDK central: cada espacio de GTM Tracking Agent lo sirve desde su propio Worker, en la cuenta de
 * Cloudflare de quien lo organiza (`/sdk/v1/tracking-sdk.js`, ver `sdk/README.md` y ARCHITECTURE.md 7.7), así
 * que el tráfico de los visitantes es del cliente. La propiedad guarda el origen de ese Worker
 * (`gtm_properties.sdk_origin`) y la URL del SDK sale siempre de ahí.
 *
 * El origen solo entra por la atestación que firma el proceso principal de Electron para un espacio que la
 * persona tiene en este equipo (`lib/desktop-token.ts`, `verifySpaceAttestation`; ruta en
 * `gtm/sdk-space-routes.ts`). Nunca viene del modelo, de un parámetro de herramienta ni de un cuerpo de
 * petición. Aun así se valida acá, porque es lo que termina dentro de un tag que se publica en el contenedor de un
 * cliente: solo `https://<nombre>.workers.dev`, sin puerto, ruta, credenciales ni consulta.
 */
import { TRACKING_SDK_URL } from '../config/app.js';
import { AppError } from '../lib/errors.js';

/** Ruta pública, estable, del SDK en el Worker de cada espacio. */
export const SDK_FILE_PATH = '/sdk/v1/tracking-sdk.js';
const WORKER_HOST = /^(?:[a-z0-9-]+\.)+workers\.dev$/i;

/** Origen normalizado de un Worker de espacio, o `null` si no es uno. */
export function parseSpaceOrigin(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 253 + 8) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (
    url.protocol !== 'https:' ||
    !WORKER_HOST.test(url.hostname) ||
    url.username ||
    url.password ||
    url.port ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    return null;
  }
  return url.origin;
}

/** Igual que `parseSpaceOrigin`, pero lanza un error legible. */
export function normalizeSpaceOrigin(value: unknown): string {
  const origin = parseSpaceOrigin(value);
  if (!origin) throw new AppError('VALIDATION_ERROR', 'La dirección del espacio no es válida.');
  return origin;
}

/** `true` si el SDK de esta propiedad sale de la variable de desarrollo `TRACKING_SDK_URL` (nunca en producción). */
function developmentOverride(): string | undefined {
  if (!TRACKING_SDK_URL) return undefined;
  try {
    const url = new URL(TRACKING_SDK_URL);
    // Se inserta dentro de un literal de JavaScript del tag: solo la URL que normaliza `URL`, sin comillas.
    return (url.protocol === 'https:' || url.protocol === 'http:') && !/["'\\<>\s]/.test(url.href) ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/**
 * URL del SDK de una propiedad: la de su espacio (`<sdkOrigin>/sdk/v1/tracking-sdk.js`) o, solo en
 * desarrollo y pruebas, la de `TRACKING_SDK_URL`. `undefined` mientras la propiedad no tenga espacio
 * asociado: no hay URL que inventar.
 */
export function trackingSdkUrlFor(property: { sdkOrigin?: string | null }): string | undefined {
  const override = developmentOverride();
  if (override) return override;
  const origin = parseSpaceOrigin(property.sdkOrigin);
  return origin ? `${origin}${SDK_FILE_PATH}` : undefined;
}

/**
 * Origen del host del SDK de una URL ya resuelta (para el `preconnect`). Cadena vacía si no es válida.
 */
export function sdkOriginOf(sdkUrl: string): string {
  try {
    return new URL(sdkUrl).origin;
  } catch {
    return '';
  }
}

/**
 * Última barrera antes de que una URL llegue a un tag: tiene que ser exactamente la del espacio de la propiedad
 * (o la de desarrollo). Lanza si no, sin importar de dónde haya salido.
 */
export function assertSdkUrlAllowed(sdkUrl: string, property: { sdkOrigin?: string | null }): void {
  if (sdkUrl !== trackingSdkUrlFor(property)) {
    throw new AppError('CONFIG_ERROR', 'La dirección del SDK no corresponde al espacio de esta propiedad.');
  }
}
