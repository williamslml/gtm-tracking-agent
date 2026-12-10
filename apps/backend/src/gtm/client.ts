/**
 * Wrapper autenticado sobre googleapis (Tag Manager API v2).
 * Ver SECURITY.md para los scopes exactos por operación y la
 * separación entre credencial de agente (sin scope publish) y
 * credencial de publicación (solo tras aprobación humana).
 */
import { google } from 'googleapis';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { gtmProperties } from '../db/schema.js';
import { AppError } from '../lib/errors.js';
import { googleApiRetryOptions } from '../lib/google-api-retry.js';
import { childLogger } from '../lib/logger.js';
import { desktopUserId, usesStape } from '../stape/desktop-user.js';
import { createStapeTagmanager } from '../stape/tagmanager-facade.js';
import type { ResolvedGtmCredential } from './credentials.js';
import {
  resolveOrganizationGoogleCredential,
  resolveOrganizationGoogleCredentialBestEffort,
} from './organization-google-connection.js';
import { type GtmPropertyRecord, GtmClient } from './gtm-client.js';
import { getProperty, setPropertyDisconnected } from './property-registry.js';

// Punto de entrada público: el resto del código (y los vi.mock de los tests)
// importa todo desde aquí, aunque la clase y el registro vivan aparte.
export { type GtmPropertyRecord, GtmClient } from './gtm-client.js';
export {
  registerProperty,
  updatePropertyBaseUrl,
  updatePropertyDescription,
  updatePropertyTaggingStyles,
  findPropertyByGtmLocation,
  getProperty,
  setPropertyDisconnected,
  setActiveWorkspace,
  clearActiveWorkspaceIfMatches,
  setTrackingSdkTagId,
  setQaEnvironment,
} from './property-registry.js';

const log = childLogger('gtm.client');

/**
 * Scopes del agente automático. NO incluye `tagmanager.publish` a propósito
 * (ver SECURITY.md 4.2/4.3 y CLAUDE.md, regla no negociable): la
 * publicación real (Fase 5) usa una credencial separada, nunca esta.
 */
export const AGENT_SCOPES = [
  'https://www.googleapis.com/auth/tagmanager.readonly',
  'https://www.googleapis.com/auth/tagmanager.edit.containers',
  'https://www.googleapis.com/auth/tagmanager.edit.containerversions',
] as const;

/**
 * Scopes de la credencial de publicación (Fase 5, ver SECURITY.md 0/4.2/4.3
 * y CLAUDE.md, regla no negociable). Es la ÚNICA credencial del sistema con
 * `tagmanager.publish` — nunca se le agrega a AGENT_SCOPES ni se comparte
 * su instancia de GtmClient con el flujo automático del modelo de IA.
 */
export const PUBLISH_SCOPES = [
  'https://www.googleapis.com/auth/tagmanager.readonly',
  'https://www.googleapis.com/auth/tagmanager.edit.containers',
  'https://www.googleapis.com/auth/tagmanager.edit.containerversions',
  'https://www.googleapis.com/auth/tagmanager.publish',
] as const;

let cachedClient: GtmClient | null = null;
let cachedPublishClient: GtmClient | null = null;

function resolveCredentials(envVar: string): Record<string, unknown> {
  const raw = process.env[envVar];
  if (!raw) {
    throw new AppError('CONFIG_ERROR', `${envVar} no está configurada (ver ENVIRONMENT.md)`);
  }
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new AppError('CONFIG_ERROR', `${envVar} no es un JSON válido`, { cause: error });
  }
}

function resolveServiceAccountCredentials(): Record<string, unknown> {
  return resolveCredentials('GOOGLE_SERVICE_ACCOUNT_JSON');
}

/**
 * `client_email` de cada Service Account, para el wizard de onboarding
 * (src/gtm/onboarding-routes.ts) — nunca hardcodear los emails, siempre
 * leerlos del JSON real configurado, igual que hace getGtmClient()/
 * getPublishGtmClient() para las credenciales.
 */
export function getAgentServiceAccountEmail(): string {
  const email = resolveServiceAccountCredentials().client_email;
  if (typeof email !== 'string') {
    throw new AppError('CONFIG_ERROR', 'GOOGLE_SERVICE_ACCOUNT_JSON no tiene client_email');
  }
  return email;
}

export function getPublishServiceAccountEmail(): string {
  const email = resolveCredentials('GOOGLE_PUBLISH_SERVICE_ACCOUNT_JSON').client_email;
  if (typeof email !== 'string') {
    throw new AppError('CONFIG_ERROR', 'GOOGLE_PUBLISH_SERVICE_ACCOUNT_JSON no tiene client_email');
  }
  return email;
}

/**
 * Cliente singleton del agente automático, autenticado con los scopes de
 * AGENT_SCOPES (nunca incluye tagmanager.publish). Uso interno con Service
 * Account (ver SECURITY.md 4.1) — el default de toda propiedad. Para una
 * propiedad con credencial OAuth por-cliente (Login con Google), usar getGtmClientForCredential() en vez
 * de esta directamente.
 */
export function getGtmClient(): GtmClient {
  // Escritorio: la conexión de la persona; el camino `agent` nunca publica.
  if (usesStape()) return new GtmClient(createStapeTagmanager(desktopUserId(), 'agent'));
  if (cachedClient) return cachedClient;
  const credentials = resolveServiceAccountCredentials();
  const auth = new google.auth.GoogleAuth({ credentials, scopes: [...AGENT_SCOPES] });
  const api = google.tagmanager({ version: 'v2', auth, ...googleApiRetryOptions() });
  log.info('cliente de GTM autenticado (scopes de agente, sin tagmanager.publish)');
  cachedClient = new GtmClient(api);
  return cachedClient;
}

/**
 * Cliente singleton de publicación — credencial DISTINTA de getGtmClient(),
 * configurada en una variable de entorno separada
 * (GOOGLE_PUBLISH_SERVICE_ACCOUNT_JSON) precisamente para que nunca puedan
 * confundirse ni compartir el mismo Service Account por accidente. Solo lo
 * llaman gtm_publish_version/gtm_rollback_to_version, y solo después de
 * verificar un approvalRecordId server-side (ver src/approval/store.ts).
 */
export function getPublishGtmClient(): GtmClient {
  // Mismo requisito que en la web: solo tras verificar el registro de aprobación.
  if (usesStape()) return new GtmClient(createStapeTagmanager(desktopUserId(), 'publish'));
  if (cachedPublishClient) return cachedPublishClient;
  const credentials = resolveCredentials('GOOGLE_PUBLISH_SERVICE_ACCOUNT_JSON');
  const auth = new google.auth.GoogleAuth({ credentials, scopes: [...PUBLISH_SCOPES] });
  const api = google.tagmanager({ version: 'v2', auth, ...googleApiRetryOptions() });
  log.warn(
    'cliente de GTM de PUBLICACIÓN autenticado (scope tagmanager.publish) — solo tras aprobación humana verificada'
  );
  cachedPublishClient = new GtmClient(api);
  return cachedPublishClient;
}

/** Sólo para tests: fuerza el próximo getGtmClient()/getPublishGtmClient() a reconstruirse. */
export function resetGtmClientCache(): void {
  cachedClient = null;
  cachedPublishClient = null;
}

/**
 * Resuelve el `GtmClient` de lectura/edición para una propiedad, según su
 * `gtm_property_credentials` (kind='agent') ya resuelta por
 * resolveAgentCredential() (src/gtm/credentials.ts) — nunca DB/Better Auth
 * acá, esta función es pura y síncrona a propósito, para poder correr
 * dentro del proceso hijo del servidor MCP (ver src/mcp/tools/gtm.tools.ts)
 * sin darle acceso a ninguno de los dos.
 *
 * `credential` ausente o `service_account`: cae al singleton de siempre,
 * sin cambio de comportamiento. `oauth`: arma un OAuth2Client seedeado
 * SOLO con el `accessToken` ya vigente que le pasaron — sin refreshToken,
 * sin client_secret, no cacheado a nivel de módulo (el token es de corta
 * vida, cachearlo entre requests distintos no tiene sentido). Nunca puede
 * terminar con scope `tagmanager.publish`: no hay client_secret disponible
 * acá para pedir un token nuevo con scopes distintos a los que ya trae.
 */
export function getGtmClientForCredential(credential?: ResolvedGtmCredential): GtmClient {
  if (!credential || credential.source === 'service_account') return getGtmClient();
  if (credential.source === 'stape') return new GtmClient(createStapeTagmanager(credential.userId, 'agent'));
  const auth = new google.auth.OAuth2();
  auth.setCredentials({ access_token: credential.accessToken });
  const api = google.tagmanager({ version: 'v2', auth, ...googleApiRetryOptions() });
  return new GtmClient(api);
}

/**
 * Igual que getGtmClientForCredential, pero para publicación — cae a
 * getPublishGtmClient() (Service Account de publish), no a getGtmClient().
 * `credential` acá viene de resolvePublishCredential() (kind='publish'),
 * nunca de resolveAgentCredential() — ver src/gtm/credentials.ts.
 */
export function getPublishGtmClientForCredential(credential?: ResolvedGtmCredential): GtmClient {
  if (!credential || credential.source === 'service_account') return getPublishGtmClient();
  // Camino `publish`: solo se llega aquí tras verificar el registro de aprobación.
  if (credential.source === 'stape') return new GtmClient(createStapeTagmanager(credential.userId, 'publish'));
  const auth = new google.auth.OAuth2();
  auth.setCredentials({ access_token: credential.accessToken });
  const api = google.tagmanager({ version: 'v2', auth, ...googleApiRetryOptions() });
  return new GtmClient(api);
}

/**
 * Revoca el acceso real de las DOS Service Accounts sobre el contenedor de
 * una propiedad — mejor esfuerzo: cada llamada se intenta por separado, un
 * fallo en una no cancela la otra, y ninguna lanza — nunca bloquea la
 * desconexión de nuestra propia base de datos por un fallo externo (pedido
 * explícito del usuario). Sin credencial `oauth` válida (nadie conectado, o
 * sin permiso de Admin en esa cuenta de GTM), no hay nada que intentar —
 * devuelve el motivo tal cual para que el caller pueda avisar.
 */
export async function revokePropertyGtmAccess(
  property: GtmPropertyRecord,
  credential: ResolvedGtmCredential
): Promise<string[]> {
  if (credential.source !== 'oauth') {
    return ['No hay ninguna cuenta de Google con permiso de administrar usuarios conectada.'];
  }
  const client = getGtmClientForCredential(credential);
  const failures: string[] = [];
  for (const email of [getAgentServiceAccountEmail(), getPublishServiceAccountEmail()]) {
    try {
      await client.revokeContainerPermission(property.accountId, email, property.containerId);
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
    }
  }
  return failures;
}

/**
 * Desconectar DE VERDAD (pedido explícito, ver conversación con el
 * usuario): revoca el acceso real de las Service Accounts en GTM con la
 * cuenta de Google de la ORGANIZACIÓN dueña de la propiedad (nunca la de
 * quien apretó el botón — ver organization-google-connection.ts, motivo
 * central de todo el rediseño de conexión por-organización), y RECIÉN AHÍ
 * marca la propiedad como desconectada — nunca al revés. Mejor esfuerzo
 * sobre GTM: si la revocación falla (sin conexión, sin permiso, GTM caído),
 * la propiedad queda desconectada en la app igual — nunca se bloquea la
 * limpieza de nuestro lado por un fallo externo — pero se devuelven los
 * motivos para que la UI avise con un toast, no lo esconda.
 *
 * Ya no recibe `userId`: derivar la credencial de `property.organizationId`
 * en vez de recibirla como parámetro hace imposible por construcción usar la
 * conexión de una organización para tocar el contenedor de otra.
 */
export async function disconnectPropertyWithRevoke(
  alias: string
): Promise<{ property: GtmPropertyRecord; revokeFailures: string[] }> {
  const property = await getProperty(alias);
  // En escritorio no hay cuentas de servicio con permisos que retirar.
  const revokeFailures = usesStape()
    ? []
    : await revokePropertyGtmAccess(property, await resolveOrganizationGoogleCredentialBestEffort(property.organizationId));
  const updated = await setPropertyDisconnected(alias, true);
  return { property: updated, revokeFailures };
}

/**
 * Reconectar DE VERDAD: vuelve a otorgar el permiso real en GTM con la
 * conexión de Google de la ORGANIZACIÓN dueña de la propiedad — a diferencia
 * de desconectar, esto SÍ falla de verdad si no se pudo otorgar (sin
 * conexión, o esa cuenta no es Admin de esa cuenta de GTM puntual). Una
 * propiedad nunca puede quedar "conectada" en la app sin estarlo realmente
 * en GTM. Si tiene éxito, guarda `grantedViaAccountId` — auditoría de con
 * qué cuenta se otorgó (ya no el mecanismo de revocación, ver
 * organization-google-connection.ts).
 */
export async function reconnectPropertyWithGrant(alias: string): Promise<GtmPropertyRecord> {
  const property = await getProperty(alias);
  if (!property.organizationId) {
    throw new AppError(
      'VALIDATION_ERROR',
      'Esta propiedad no pertenece a ninguna organización. Vuelve a conectarla desde Ajustes.'
    );
  }
  if (usesStape()) {
    // Sin permisos que otorgar: basta con que la conexión de la persona vea el contenedor.
    const containers = await getGtmClient().listContainers(property.accountId);
    if (!containers.some((container) => container.containerId === property.containerId)) {
      throw new AppError('GTM_PERMISSION_DENIED', 'Tu cuenta de Google no tiene acceso a ese contenedor.');
    }
    await db.update(gtmProperties).set({ disconnectedAt: null }).where(eq(gtmProperties.alias, alias));
    return getProperty(alias);
  }
  const credential = await resolveOrganizationGoogleCredential(property.organizationId);
  if (credential.source !== 'oauth') {
    throw new AppError(
      'VALIDATION_ERROR',
      'Conecta la cuenta de Google de esta organización (con permiso de administrador en la cuenta de GTM correspondiente) antes de reconectar esta propiedad.'
    );
  }
  const client = getGtmClientForCredential(credential);
  await client.grantContainerPermission(
    property.accountId,
    getAgentServiceAccountEmail(),
    property.containerId,
    'approve'
  );
  await client.grantContainerPermission(
    property.accountId,
    getPublishServiceAccountEmail(),
    property.containerId,
    'publish'
  );

  await db
    .update(gtmProperties)
    .set({ disconnectedAt: null, grantedViaAccountId: credential.accountId })
    .where(eq(gtmProperties.alias, alias));
  return getProperty(alias);
}

/**
 * `publicId` real del contenedor (`GTM-XXXXXXX`, el que usa la URL de
 * `gtm.js?id=...`) — NUNCA el `containerId` interno de `GtmPropertyRecord`.
 * Hace falta para armar `containerConfigs` del QA cruzado entre 2
 * contenedores (ver ARCHITECTURE.md 12.3, `apps/backend/src/qa/run-qa-cycle.ts`).
 * Usa la Service Account del agente (nunca una credencial por-usuario) —
 * es una operación de orquestación interna, no una tool de chat.
 */
export async function resolveContainerPublicId(propertyAlias: string): Promise<string> {
  const property = await getProperty(propertyAlias);
  const containers = await getGtmClient().listContainers(property.accountId);
  const match = containers.find((c) => c.containerId === property.containerId);
  if (!match) {
    throw new AppError(
      'GTM_API_ERROR',
      `No se encontró el contenedor "${property.containerId}" en la cuenta "${property.accountId}" (propiedad "${propertyAlias}").`
    );
  }
  return match.publicId;
}

