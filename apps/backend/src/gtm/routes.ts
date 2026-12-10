/**
 * Endpoints de solo lectura sobre propiedades GTM.
 * `GET /api/properties` — Panel de conexión (REQUIREMENTS.md "①"): lista
 * SOLO las propiedades donde la sesión tiene algún rol (M3, enforcement) —
 * nunca el registro global. El registro en sí (`registerProperty`) se hace
 * vía el wizard de onboarding self-service (`POST /api/gtm-onboarding/setup`,
 * src/gtm/onboarding-routes.ts) — ver ARCHITECTURE.md 12.1.
 * `GET /api/properties/:propertyAlias/event-contracts` — Panel de
 * aprobación (REQUIREMENTS.md "④"), contratos de evento donde la propiedad
 * participa como emisora o receptora (ARCHITECTURE.md sección 12.2).
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  disconnectPropertyWithRevoke,
  getGtmClientForCredential,
  getProperty,
  reconnectPropertyWithGrant,
  updatePropertyBaseUrl,
  updatePropertyDescription,
  updatePropertyTaggingStyles,
} from './client.js';
import { TAGGING_STYLES } from './tagging-style.js';
import { getSdkRoleGate } from './container-roles.js';
import { detectTaggingStyle } from './tagging-style-detection.js';
import { resolveAgentCredential } from './credentials.js';
import { listEventContracts } from './contracts.js';
import { DISCONNECTED_PROPERTY_RETENTION_DAYS } from './property-cleanup.js';
import { renamePropertyAlias } from './property-rename.js';
import { getTrackingSdkStatus, installAndPublishTrackingSdk } from './sdk-install-and-publish.js';
import { listAccessibleProperties, listDisconnectedPropertiesForOrg } from '../access/property-access.js';
import { authorize, requireOrgAdmin } from '../lib/authorize.js';
import { requireSession } from '../lib/session-auth.js';
import { AppError } from '../lib/errors.js';
import { childLogger } from '../lib/logger.js';

const log = childLogger('gtm.routes');

const renameBodySchema = z.object({ newAlias: z.string().min(1) });
const baseUrlBodySchema = z.object({
  baseUrl: z.string().url('Ingresa una URL válida, por ejemplo https://tusitio.com.'),
});
const descriptionBodySchema = z.object({ description: z.string().max(200) });
const taggingStylesBodySchema = z.object({
  styles: z
    .array(z.enum(TAGGING_STYLES))
    .min(1, 'Elige al menos una forma de etiquetar')
    .max(TAGGING_STYLES.length),
});

export function registerPropertyRoutes(app: FastifyInstance): void {
  app.get('/api/properties', async (request) => {
    const session = await requireSession(request);
    return listAccessibleProperties(session.userId, session.activeOrganizationId);
  });

  /**
   * Propiedades desconectadas de la organización activa — para la sección
   * de "Reconectar" en Ajustes → Google Tag Manager. Requiere organización
   * activa; sin eso no hay forma de saber cuáles son "de esta org".
   */
  app.get('/api/properties/disconnected', async (request) => {
    const session = await requireOrgAdmin(request);
    if (!session.activeOrganizationId) {
      throw new AppError('UNAUTHORIZED', 'Elige una organización activa antes de esta acción.');
    }
    const rows = await listDisconnectedPropertiesForOrg(session.activeOrganizationId);
    const now = Date.now();
    return rows.map(({ alias, accountId, containerId, disconnectedAt }) => {
      const elapsedDays = disconnectedAt ? (now - disconnectedAt.getTime()) / (24 * 60 * 60 * 1000) : 0;
      const daysUntilDeletion = Math.max(0, Math.ceil(DISCONNECTED_PROPERTY_RETENTION_DAYS - elapsedDays));
      // accountId/containerId: mismo popup de detalles que una propiedad
      // activa (Container ID, Alias, Cuenta) — antes esta ruta no los
      // mandaba y el popup de una desconectada tenía que ser uno distinto,
      // más pobre, solo con los días hasta el borrado (pedido explícito:
      // "tanto propiedad conectadas como desconectadas tienen el mismo
      // popup de detalles").
      return { alias, accountId, containerId, daysUntilDeletion };
    });
  });

  /**
   * Desconectar/reconectar DE VERDAD (pedido explícito, ver conversación con
   * el usuario) — gateado por `requireOrgAdmin`, igual que el alta
   * (`POST /api/gtm-onboarding/setup`), no por rol de propiedad: es una
   * acción que afecta a TODA la organización, no solo a quien la ejecuta.
   * `requireOrgAdmin` sola no alcanza acá — solo confirma que la sesión es
   * admin/owner de SU organización activa, nunca que la propiedad puntual
   * pertenezca a esa organización. Sin este chequeo, un admin de la
   * Organización A podría desconectar una propiedad de la Organización B
   * con solo conocer o adivinar su alias.
   *
   * Desconectar revoca el acceso real en GTM (mejor esfuerzo — nunca bloquea
   * la desconexión en la app si GTM falla, pero devuelve `revokeFailures`
   * para que el frontend avise con un toast). Reconectar vuelve a
   * OTORGARLO de verdad con la cuenta de Google actual — si esa cuenta no es
   * Admin de esa cuenta de GTM, la reconexión falla de verdad, nunca queda
   * "conectada" en la app sin estarlo en GTM.
   */
  app.post<{ Params: { propertyAlias: string } }>('/api/properties/:propertyAlias/disconnect', async (request) => {
    const session = await requireOrgAdmin(request);
    const property = await getProperty(request.params.propertyAlias);
    if (property.organizationId !== session.activeOrganizationId) {
      throw new AppError('UNAUTHORIZED', 'Esta propiedad no pertenece a tu organización activa.');
    }
    return disconnectPropertyWithRevoke(request.params.propertyAlias);
  });

  app.post<{ Params: { propertyAlias: string } }>('/api/properties/:propertyAlias/reconnect', async (request) => {
    const session = await requireOrgAdmin(request);
    const property = await getProperty(request.params.propertyAlias);
    if (property.organizationId !== session.activeOrganizationId) {
      throw new AppError('UNAUTHORIZED', 'Esta propiedad no pertenece a tu organización activa.');
    }
    const reconnected = await reconnectPropertyWithGrant(request.params.propertyAlias);

    // Bug real corregido (2026-09-15, hallazgo del usuario: "le di a
    // desconectar y volví a conectar y no hizo nada" — esto es el botón
    // "Reconectar" de Ajustes → Google Tag Manager → Propiedades inactivas,
    // DISTINTO del wizard "Configurar propiedad nueva" en
    // onboarding-routes.ts, que sí instala el SDK proactivamente. Este
    // camino solo volvía a otorgar permisos y a marcar la propiedad como
    // activa — nunca instalaba nada.
    //
    // Segundo bug real corregido (2026-09-15, mismo día): acá el `await` de
    // `installAndPublishTrackingSdk` sí bloqueaba, aunque el comentario de
    // arriba ya decía "nunca bloquea" — bloqueaba el TIEMPO de respuesta,
    // no solo tragaba errores. El hallazgo del usuario: "el vinculado recién
    // aparece cuando está con el mensaje SDK" — la propiedad quedaba
    // reconectada en la base casi al instante (`reconnectPropertyWithGrant`
    // de arriba), pero el HTTP response no volvía hasta que TERMINABA el
    // ciclo completo de instalar+publicar el SDK (varios segundos reales:
    // crear workspace, tag, trigger, versión, publicar), así que el
    // frontend no se enteraba de que ya estaba reconectada hasta ahí.
    // Ahora NO se espera — corre en segundo plano (el proceso de Node sigue
    // vivo, no es una función serverless que se corta al responder) y el
    // response vuelve apenas termina de reconectar de verdad.
    void (async () => {
      try {
        const agentCredential = await resolveAgentCredential(reconnected.alias);
        const result = await installAndPublishTrackingSdk(reconnected.alias, agentCredential, session.email);
        log.info(
          { propertyAlias: reconnected.alias, result: result.status },
          'SDK de tracking: resultado de la instalación proactiva al reconectar la propiedad'
        );
      } catch (error) {
        log.warn(
          { err: error, propertyAlias: reconnected.alias },
          'no se pudo instalar/publicar el SDK de tracking al reconectar la propiedad'
        );
      }
    })();

    return reconnected;
  });

  /**
   * Renombrar el alias — pedido explícito desde el popup de detalles de una
   * propiedad (activa o desconectada). `renamePropertyAlias` (property-rename.ts)
   * se encarga de repuntar las ~9 tablas que referencian el alias viejo.
   * Mismo gate que desconectar/reconectar: `requireOrgAdmin` + verificar que
   * la propiedad sea de la organización activa (no solo que la sesión sea
   * admin de ALGUNA organización).
   */
  app.post<{ Params: { propertyAlias: string }; Body: unknown }>(
    '/api/properties/:propertyAlias/rename',
    async (request) => {
      const session = await requireOrgAdmin(request);
      const property = await getProperty(request.params.propertyAlias);
      if (property.organizationId !== session.activeOrganizationId) {
        throw new AppError('UNAUTHORIZED', 'Esta propiedad no pertenece a tu organización activa.');
      }
      const body = renameBodySchema.parse(request.body);
      return renamePropertyAlias(request.params.propertyAlias, body.newAlias);
    }
  );

  /**
   * Editar el dominio del sitio desde el popup de detalles (pedido
   * explícito) — a diferencia de rename/disconnect/reconnect (org-admin,
   * afectan a toda la organización o requieren revocar/otorgar acceso real
   * en GTM), esto es una config operativa de la propiedad en sí: `editor`+
   * alcanza, mismo criterio que "Ejecutar" QA. `updatePropertyBaseUrl`
   * (client.ts) es un UPDATE directo, sin cascada — `base_url` no es una FK
   * que otra tabla referencie, a diferencia del alias.
   */
  app.post<{ Params: { propertyAlias: string }; Body: unknown }>(
    '/api/properties/:propertyAlias/base-url',
    async (request) => {
      const { propertyAlias } = request.params;
      await authorize(request, propertyAlias, 'editor');
      const body = baseUrlBodySchema.parse(request.body);
      return updatePropertyBaseUrl(propertyAlias, body.baseUrl);
    }
  );

  /**
   * Editar la descripción libre de la propiedad para "Knowledge" (qué tipo
   * de sitio es, a qué se dedica — ver gtm/knowledge.ts) desde el popup de
   * detalles — mismo gate/criterio que base-url: config operativa de la
   * propiedad en sí, `editor`+ alcanza.
   */
  app.post<{ Params: { propertyAlias: string }; Body: unknown }>(
    '/api/properties/:propertyAlias/description',
    async (request) => {
      const { propertyAlias } = request.params;
      await authorize(request, propertyAlias, 'editor');
      const body = descriptionBodySchema.parse(request.body);
      return updatePropertyDescription(propertyAlias, body.description);
    }
  );

  /**
   * Estilos de etiquetado que admite la propiedad (`sdk`, `native` o los dos;
   * ver gtm/tagging-style.ts), desde el detalle de la propiedad. Configuración
   * operativa, `editor`+; pero si el cambio decide si el SDK se instala (un
   * constructor confirmado gana o pierde `sdk`), `approver`+, igual que
   * confirmar el rol (container-role-routes.ts). Quitar `sdk` nunca borra
   * nada de GTM: solo hace que GTM Tracking Agent deje de instalar el SDK. Agregarlo a un
   * constructor confirmado dispara la misma instalación proactiva que
   * confirmar su rol, con su workspace exclusivo y su guard intactos.
   */
  app.post<{ Params: { propertyAlias: string }; Body: unknown }>(
    '/api/properties/:propertyAlias/tagging-styles',
    async (request) => {
      const { propertyAlias } = request.params;
      const editorSession = await authorize(request, propertyAlias, 'editor');
      const body = taggingStylesBodySchema.parse(request.body);
      const gateBefore = await getSdkRoleGate(propertyAlias);
      const sdkBefore = gateBefore === 'install';
      const sdkAfter = (gateBefore === 'install' || gateBefore === 'native-only') && body.styles.includes('sdk');
      const session = sdkBefore !== sdkAfter ? await authorize(request, propertyAlias, 'approver') : editorSession;
      const saved = await updatePropertyTaggingStyles(propertyAlias, body.styles);
      if (!sdkBefore && (await getSdkRoleGate(propertyAlias)) === 'install') {
        void (async () => {
          try {
            const credential = await resolveAgentCredential(propertyAlias);
            const result = await installAndPublishTrackingSdk(propertyAlias, credential, session.email);
            log.info({ propertyAlias, result: result.status }, 'SDK de tracking: resultado al agregar el estilo sdk');
          } catch (error) {
            log.warn({ err: error, propertyAlias }, 'no se pudo instalar/publicar el SDK al agregar el estilo sdk');
          }
        })();
      }
      return saved;
    }
  );

  /**
   * Sugerencia de estilos según cómo está etiquetado hoy el contenedor (solo
   * lectura sobre la versión publicada). `viewer`+: no muta nada; la
   * sugerencia nunca se aplica sola.
   */
  app.get<{ Params: { propertyAlias: string } }>(
    '/api/properties/:propertyAlias/tagging-styles/suggestion',
    async (request) => {
      const { propertyAlias } = request.params;
      await authorize(request, propertyAlias, 'viewer');
      const credential = await resolveAgentCredential(propertyAlias);
      return detectTaggingStyle(propertyAlias, credential);
    }
  );

  app.get<{ Params: { propertyAlias: string } }>('/api/properties/:propertyAlias/event-contracts', async (request) => {
    const { propertyAlias } = request.params;
    await authorize(request, propertyAlias, 'viewer');
    return listEventContracts(propertyAlias);
  });

  /**
   * Todos los workspaces del contenedor, no solo el `activeWorkspaceId` de
   * la propiedad — `gtm_create_isolated_workspace` (REQUIREMENTS.md 1.4:
   * "aislar un cambio... para aprobarlo y publicarlo de forma
   * independiente") crea uno que nunca reemplaza al activo; sin esta ruta,
   * un workspace aislado no aparecía en ninguna pantalla de `ui/` para
   * poder revisarlo o aprobarlo. `GtmClient.listWorkspaces()` ya existía,
   * usado internamente por `getOrCreateDefaultWorkspace()` — nunca antes
   * expuesto vía HTTP.
   */
  /**
   * Estado real del SDK, de SOLO LECTURA (pedido explícito, 2026-09-14: "si
   * está instalado en detalle de propiedad debería estar instalado, de lo
   * contrario debe salir NO instalado" — el popup necesita mostrarlo sin
   * que el usuario tenga que apretar el botón). `viewer`+ alcanza, nunca
   * muta nada (`getTrackingSdkStatus`, nunca crea el workspace aislado si
   * no existe todavía).
   */
  app.get<{ Params: { propertyAlias: string } }>('/api/properties/:propertyAlias/sdk-install', async (request) => {
    const { propertyAlias } = request.params;
    await authorize(request, propertyAlias, 'viewer');
    const credential = await resolveAgentCredential(propertyAlias);
    return getTrackingSdkStatus(propertyAlias, credential);
  });

  /**
   * "Verificar SDK" del popup de detalles (pedido explícito, tras un bug
   * real donde la instalación proactiva al conectar la propiedad fallaba en
   * silencio — ver tracking-sdk-install.ts). Reusa exactamente la misma
   * función que la instalación proactiva y la tool del chat
   * (`installAndPublishTrackingSdk`), pero a diferencia de esas dos, acá el
   * error NO se traga: mostrar el motivo real es todo el punto de este
   * botón. `approver`+: este clic PUBLICA en GTM, así que exige el mismo rol
   * que publicar. La instalación automática al conectar no pasa por acá.
   */
  app.post<{ Params: { propertyAlias: string } }>('/api/properties/:propertyAlias/sdk-install', async (request) => {
    const { propertyAlias } = request.params;
    const session = await authorize(request, propertyAlias, 'approver');
    const credential = await resolveAgentCredential(propertyAlias);
    return installAndPublishTrackingSdk(propertyAlias, credential, session.email);
  });

  app.get<{ Params: { propertyAlias: string } }>('/api/properties/:propertyAlias/workspaces', async (request) => {
    const { propertyAlias } = request.params;
    await authorize(request, propertyAlias, 'viewer');
    const credential = await resolveAgentCredential(propertyAlias);
    const client = getGtmClientForCredential(credential);
    const property = await getProperty(propertyAlias);
    const workspaces = await client.listWorkspaces(property);
    return workspaces.map((workspace) => ({ workspaceId: workspace.workspaceId ?? '', name: workspace.name ?? '' }));
  });
}
