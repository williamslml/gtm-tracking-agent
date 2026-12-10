/**
 * Wizard de onboarding self-service — Ajustes → Integraciones → "Configurar
 * propiedad nueva". Automatiza lo que antes era 100% manual en
 * tagmanager.google.com (Admin → User Management) y el
 * alta de la propiedad (antes solo yo la hacía a mano, ver ARCHITECTURE.md
 * 12.1) — un `owner`/`admin` de organización hace todo desde la web app.
 *
 * En escritorio no se otorgan permisos a cuentas de servicio: se usa la conexión
 * de Stape de quien agrega la propiedad.
 *
 * Igual que container-routes.ts, deliberadamente fuera del set de tools de
 * chat: sin `propertyAlias` no hay RBAC por propiedad que aplicarle, así que
 * queda gateado por rol de organización (`requireOrgAdmin`).
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  findPropertyByGtmLocation,
  getAgentServiceAccountEmail,
  getGtmClientForCredential,
  getPublishServiceAccountEmail,
  registerProperty,
} from './client.js';
import { resolveOrganizationGoogleCredential } from './organization-google-connection.js';
import { resolveAgentCredential, type ResolvedGtmCredential } from './credentials.js';
import { usesStape } from '../stape/desktop-user.js';
import { grantPropertyAccess } from '../access/property-access.js';
import { AppError } from '../lib/errors.js';
import { requireOrgAdmin } from '../lib/authorize.js';
import { installAndPublishTrackingSdk } from './sdk-install-and-publish.js';
import { readSpaceAttestation } from './sdk-space-routes.js';
import { childLogger } from '../lib/logger.js';

const log = childLogger('gtm.onboarding-routes');

const setupBodySchema = z.object({
  alias: z.string().min(1),
  accountId: z.string().min(1),
  containerId: z.string().min(1),
  // Obligatorio (pedido explícito): sin esto, el chat tenía que preguntar o
  // adivinar el dominio en cada tarea sobre esta propiedad. Editable después
  // desde el popup de detalles (POST .../base-url, gtm/routes.ts).
  baseUrl: z.string().url('Ingresa una URL válida, por ejemplo https://tusitio.com.'),
});

/** Escritorio: la conexión de la persona. Web: la cuenta de Google de la organización. */
async function onboardingCredential(userId: string, organizationId: string): Promise<ResolvedGtmCredential> {
  return usesStape() ? { source: 'stape', userId } : resolveOrganizationGoogleCredential(organizationId);
}

export function registerOnboardingRoutes(app: FastifyInstance): void {
  app.get('/api/gtm-onboarding/accounts', async (request) => {
    const session = await requireOrgAdmin(request);
    if (!session.activeOrganizationId) {
      throw new AppError('UNAUTHORIZED', 'Elige una organización activa antes de configurar una propiedad.');
    }
    const client = getGtmClientForCredential(await onboardingCredential(session.userId, session.activeOrganizationId));
    return client.listAccounts();
  });

  app.get<{ Params: { accountId: string } }>('/api/gtm-onboarding/accounts/:accountId/containers', async (request) => {
    const session = await requireOrgAdmin(request);
    if (!session.activeOrganizationId) {
      throw new AppError('UNAUTHORIZED', 'Elige una organización activa antes de configurar una propiedad.');
    }
    const client = getGtmClientForCredential(await onboardingCredential(session.userId, session.activeOrganizationId));
    return client.listContainers(request.params.accountId);
  });

  app.post<{ Body: unknown }>('/api/gtm-onboarding/setup', async (request) => {
    const session = await requireOrgAdmin(request);
    if (!session.activeOrganizationId) {
      throw new AppError('UNAUTHORIZED', 'Elige una organización activa antes de configurar una propiedad.');
    }
    const body = setupBodySchema.parse(request.body);
    // Espacio que sirve el SDK de esta propiedad, si la interfaz mandó la atestación del proceso principal (gtm/sdk-space-routes.ts).
    const sdkOrigin = await readSpaceAttestation(request, session.email);

    // Reconectar de verdad es "el mismo contenedor de GTM", no "el mismo
    // texto de alias" — si ya existe una propiedad (conectada o
    // desconectada) apuntando a este account_id+container_id, hay que
    // reactivar ESA fila con SU alias original, nunca crear una nueva con lo
    // que se haya tipeado ahora (bug real reportado por el usuario: tipear
    // un alias distinto dejaba la propiedad vieja desconectada para siempre
    // y creaba una suelta). Si ya está CONECTADA, no hay nada que
    // reconectar — es un intento de duplicar el mismo contenedor, rechazarlo
    // siempre (aunque el alias tipeado coincida con el que ya tiene: no
    // vale la pena volver a otorgar los mismos permisos ni confundir con un
    // "listo" silencioso — bug real reportado: "le di a agregar... y me
    // siguió saliendo la misma propiedad", sin ningún aviso de qué pasó).
    const existing = await findPropertyByGtmLocation(body.accountId, body.containerId);
    if (existing && !existing.disconnectedAt) {
      throw new AppError(
        'VALIDATION_ERROR',
        `Ese contenedor de GTM ya está conectado como la propiedad "${existing.alias}", no hace falta vincularlo de nuevo.`
      );
    }
    const alias = existing?.alias ?? body.alias;
    // Sin permisos que otorgar, ver el contenedor no basta para quedarse con la propiedad de otro espacio.
    if (usesStape() && existing && existing.organizationId !== session.activeOrganizationId) {
      throw new AppError('VALIDATION_ERROR', 'Ese contenedor ya pertenece a otra organización en este equipo.');
    }

    const credential = await onboardingCredential(session.userId, session.activeOrganizationId);
    const client = getGtmClientForCredential(credential);

    if (!usesStape()) {
      await client.grantContainerPermission(body.accountId, getAgentServiceAccountEmail(), body.containerId, 'approve');
      await client.grantContainerPermission(body.accountId, getPublishServiceAccountEmail(), body.containerId, 'publish');
    }

    // publicId real del contenedor (GTM-XXXXXXX) — se resuelve acá, una sola
    // vez al registrar/reconectar, y se guarda (ver comentario en
    // db/schema.ts) para no tener que pedirlo en vivo a la API de GTM cada
    // vez que se muestra la propiedad en la UI (pedido explícito).
    const containers = await client.listContainers(body.accountId);
    const container = containers.find((c) => c.containerId === body.containerId);
    if (usesStape() && !container) {
      throw new AppError('GTM_PERMISSION_DENIED', 'Tu cuenta de Google no tiene acceso a ese contenedor.');
    }
    const containerPublicId = container?.publicId;

    const property = await registerProperty({
      alias,
      accountId: body.accountId,
      containerId: body.containerId,
      credentialsRef: usesStape() ? 'stape' : 'default',
      organizationId: session.activeOrganizationId,
      // resolveOrganizationGoogleCredential ya garantiza source==='oauth'
      // (lanza si no) — grantContainerPermission de arriba ni siquiera
      // hubiera podido correr sin eso.
      grantedViaAccountId: credential.source === 'oauth' ? credential.accountId : undefined,
      containerPublicId,
      baseUrl: body.baseUrl,
      ...(sdkOrigin ? { sdkOrigin } : {}),
    });
    await grantPropertyAccess(alias, session.activeOrganizationId, session.userId, 'admin');

    // Instalación proactiva del SDK de tracking (sdk/README.md) — toda
    // propiedad conectada desde ahora ya tiene el tag de instalación desde
    // el día uno, sin depender de que el chat se acuerde de llamar a
    // gtm_ensure_tracking_sdk_installed. Nunca bloquea la conexión de la
    // propiedad: sin un espacio asociado a la propiedad, o ante cualquier error
    // de GTM, se ignora en silencio (solo se loguea) — a diferencia de la
    // ruta manual "Verificar SDK" (POST .../sdk-install, gtm/routes.ts),
    // que reusa la misma función pero SÍ deja propagar el error, porque ahí
    // mostrárselo al usuario es todo el punto.
    //
    // Bug real corregido (2026-09-15, hallazgo del usuario: "cuando conecto
    // o reconecto una propiedad no instala ningún SDK, ni siquiera evalúa si
    // existe o no"): acá se pasaba `credential` — la del ADMIN de la
    // organización (`resolveOrganizationGoogleCredential`, scope ÚNICO
    // `tagmanager.manage.users`, solo alcanza para otorgar permisos, ver
    // auth.ts) — en vez de la credencial del AGENTE (edición/aprobación,
    // AGENT_SCOPES). `installAndPublishTrackingSdk` necesita listar/crear
    // workspaces, tags y triggers — ninguna de esas operaciones está
    // cubierta por `tagmanager.manage.users`, así que fallaba en el primer
    // llamado a GTM, siempre, silenciosamente (el catch de acá solo logueaba
    // un warning que nadie veía). Con la credencial correcta del agente.
    // Segundo bug real corregido (2026-09-15, mismo hallazgo que en
    // gtm/routes.ts, ruta de "Reconectar"): acá el `await` bloqueaba el
    // TIEMPO de respuesta, no solo tragaba errores — la propiedad quedaba
    // registrada casi al instante, pero el response no volvía hasta que
    // terminaba el ciclo completo de instalar+publicar el SDK (varios
    // segundos reales). No se espera — corre en segundo plano.
    void (async () => {
      try {
        const agentCredential = await resolveAgentCredential(alias);
        const result = await installAndPublishTrackingSdk(alias, agentCredential, session.email);
        log.info({ propertyAlias: alias, result: result.status }, 'SDK de tracking: resultado de la instalación proactiva al conectar la propiedad');
      } catch (error) {
        log.warn({ err: error, propertyAlias: alias }, 'no se pudo instalar/publicar el SDK de tracking al conectar la propiedad');
      }
    })();

    return property;
  });
}
