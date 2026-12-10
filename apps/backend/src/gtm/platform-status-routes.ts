/**
 * Estado de las plataformas de destino de una propiedad (rutas HTTP, ver
 * ARCHITECTURE.md 12.8): es lo que consume el panel de detalles para mostrar
 * "Instalado / No instalado / Falta publicar / Falta consentimiento" por
 * plataforma, igual que el estado del SDK.
 *
 * Solo lectura: rol `viewer`+. No toca GTM más allá de leerlo.
 */
import type { FastifyInstance } from 'fastify';
import { authorize } from '../lib/authorize.js';
import { AppError } from '../lib/errors.js';
import { getPlatformsStatus } from './platform-status.js';
import { getProperty } from './client.js';
import { sdkOriginOf, trackingSdkUrlFor } from './sdk-origin.js';
import { buildTrackingSdkHeadSnippet, buildTrackingSdkTagHtml } from './tracking-sdk-install.js';
import { resolveWorkspaceId } from './workspace-resolution.js';

export function registerPlatformStatusRoutes(app: FastifyInstance): void {
  /**
   * Las dos formas de instalar el SDK de tracking, para el popup que se abre al
   * hacer clic en "Instalado" del detalle de la propiedad: el tag de GTM
   * (recomendado, lo maneja el agente) y el snippet para pegar a mano en el
   * `<head>`. Salen de la MISMA fuente que usa el backend para generar el tag
   * (`tracking-sdk-install.ts`), así que no pueden quedar desincronizados.
   */
  app.get('/api/properties/:propertyAlias/sdk-install-options', async (request) => {
    const { propertyAlias } = request.params as { propertyAlias: string };
    await authorize(request, propertyAlias, 'viewer');
    // La URL sale del espacio de la propiedad (`gtm/sdk-origin.ts`). Sin espacio asociado no hay snippets
    // que mostrar. `sdkOrigin` es el origen que la política de contenido (CSP) del sitio tiene que permitir
    // en `script-src` (y en `connect-src` si el sitio la restringe).
    const sdkUrl = trackingSdkUrlFor(await getProperty(propertyAlias));
    if (!sdkUrl) return { gtmTagHtml: '', headSnippet: '', sdkOrigin: null };
    return {
      gtmTagHtml: buildTrackingSdkTagHtml(sdkUrl),
      headSnippet: buildTrackingSdkHeadSnippet(sdkUrl),
      sdkOrigin: sdkOriginOf(sdkUrl),
    };
  });

    app.get('/api/properties/:propertyAlias/platform-status', async (request) => {
      const { propertyAlias } = request.params as { propertyAlias: string };
      await authorize(request, propertyAlias, 'viewer');
      // El workspace sale de la propiedad (o de `?workspaceId=` para revisar uno
      // aislado). Nunca se crea uno acá: es una ruta de solo lectura. El
      // override pasa por `resolveWorkspaceId` como en el resto de las rutas
      // (antes se tomaba crudo del query string, sin validar pertenencia).
      const query = request.query as { workspaceId?: string };
      let workspaceId: string | null;
      try {
        workspaceId = await resolveWorkspaceId(propertyAlias, query.workspaceId);
      } catch (error) {
        // Sin workspace activo y sin override, esta ruta es la que alimenta la
        // tarjeta del detalle de la propiedad: se mantiene el contrato viejo
        // ("todavía no hay workspace") en vez de tirar 400.
        if (error instanceof AppError && error.code === 'VALIDATION_ERROR' && !query.workspaceId) {
          return { platforms: [], error: 'sin-workspace' };
        }
        throw error;
      }
      const platforms = await getPlatformsStatus(propertyAlias, workspaceId);
      return { platforms };
    });
}
