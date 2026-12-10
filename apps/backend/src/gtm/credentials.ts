/**
 * Qué credencial usa el agente para hablarle a la API de GTM en nombre de
 * un usuario — siempre la Service Account compartida (ver `AGENT_SCOPES`/
 * `getGtmClient()`, src/gtm/client.ts). Hubo un modelo anterior de OAuth
 * por-propiedad (tabla `gtm_property_credentials`) — se sacó por completo
 * al converger en "una sola cuenta general de Google por
 * usuario". Esa decisión se reabrió a su vez (pedido explícito: independencia
 * total entre organizaciones, ver ARCHITECTURE.md 13.7) — ahora
 * es "una sola cuenta de Google por ORGANIZACIÓN" (`organization_google_connections`,
 * src/gtm/organization-google-connection.ts), que reemplazó a la ya
 * eliminada `resolveOwnGoogleCredential(userId)` de este archivo.
 * `resolveAgentCredential`/`resolvePublishCredential` (abajo) NO cambiaron
 * en nada por ninguna de las dos reaperturas — siguen siendo, y siempre
 * fueron, el punto único que decide qué usa el agente para OPERAR (siempre
 * Service Account); la conexión personal/de-organización solo decide quién
 * puede otorgarle/revocarle permiso a esas Service Accounts, nunca qué
 * credencial edita o publica.
 */
import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { account } from '../db/schema.js';
import { desktopUserId, usesStape } from '../stape/desktop-user.js';

// Exportado — src/auth/google-account-routes.ts lo reusa para decirle al
// frontend, ANTES de intentar nada, si la cuenta de Google ya conectada
// (login) tiene o no este scope puntual. Sin esto, el wizard de onboarding
// solo sabía "hay alguna cuenta de Google conectada" (true/false), lo cual
// no alcanza: alguien puede estar logueado con Google (scopes básicos de
// login) sin tener este scope de administrar usuarios de GTM — bug real
// reportado por el usuario: clickear "+" con una propiedad ya conectada
// igual abría el popup mostrando "hace falta conectar tu cuenta de
// Google...", confuso porque la cuenta SÍ estaba conectada (solo le
// faltaba este scope puntual, no visible en el `connected: true` que ya
// devolvía esa ruta).
export const MANAGE_USERS_SCOPE = 'https://www.googleapis.com/auth/tagmanager.manage.users';

/**
 * "La cuenta de Google del usuario para el provider X" — NUNCA es tan simple
 * como `WHERE userId AND providerId LIMIT 1` sin orden: se asumía que Better
 * Auth colapsaba cualquier vínculo repetido al mismo `providerId` en una
 * sola fila (ver comentarios de abajo, ahora corregidos), pero leyendo
 * node_modules/better-auth/dist/oauth2/link-account.mjs (`handleOAuthUserInfo`)
 * se confirmó lo contrario: vincular una cuenta de Google DISTINTA a la ya
 * vinculada (`linkSocial` con una identidad externa que todavía no es dueña
 * de ninguna fila) llama a `internalAdapter.linkAccount()`, que es un CREATE
 * puro — no hay ningún UNIQUE en `(user_id, provider_id)` en el schema que
 * lo impida. Un usuario puede terminar con 2+ filas `account` para el mismo
 * `providerId` (típicamente: la cuenta de Google con la que hizo login, más
 * la que vinculó después específicamente para GTM). Sin ORDER BY, SQLite
 * devuelve la más vieja — casi siempre la del login, nunca la recién
 * conectada para GTM. `ORDER BY updated_at DESC` hace que gane la vinculada
 * (o re-autenticada) más recientemente, que es la semántica real que
 * `linkSocial`/reconectar siempre quisieron tener.
 */
export async function findMostRecentAccountForProvider(userId: string, providerId: string) {
  const [row] = await db
    .select()
    .from(account)
    .where(and(eq(account.userId, userId), eq(account.providerId, providerId)))
    .orderBy(desc(account.updatedAt))
    .limit(1);
  return row ?? null;
}

/**
 * Lo que efectivamente llega a `getGtmClientForCredential()` (src/gtm/client.ts).
 * Nunca lleva `refreshToken`/`client_secret` — ver comentario de
 * `resolveAgentCredential` sobre por qué eso importa. `accountId` (la fila
 * `account` de la que salió el token) va aparte del propio
 * `ResolvedGtmCredential` porque `disconnectPropertyWithRevoke`/
 * `reconnectPropertyWithGrant` (src/gtm/client.ts) necesitan guardar CON QUÉ
 * cuenta se otorgó/revocó cada propiedad (`gtm_properties.grantedViaAccountId`).
 */
export type ResolvedGtmCredential =
  | { source: 'service_account' }
  | { source: 'oauth'; accessToken: string; accountId: string }
  /** Conexión propia de la persona mediante Stape (escritorio); el límite lo pone `stape/policy.ts`. */
  | { source: 'stape'; userId: string };

/**
 * Qué credencial usar para las llamadas de LECTURA/EDICIÓN del agente —
 * siempre la Service Account compartida, ver el comentario de cabecera
 * sobre por qué esto ya no depende de la propiedad ni del usuario. Se
 * mantiene como función (en vez de que cada caller use `getGtmClient()`
 * directo) para conservar un único punto de esta decisión.
 */
export async function resolveAgentCredential(_propertyAlias: string): Promise<ResolvedGtmCredential> {
  if (usesStape()) return { source: 'stape', userId: desktopUserId() };
  return { source: 'service_account' };
}

/**
 * Qué credencial usar para PUBLICAR — mismo criterio que
 * `resolveAgentCredential`, siempre la Service Account de publicación
 * (`getPublishGtmClient()`, src/gtm/client.ts). Llamada desde
 * gtm_publish_version/gtm_rollback_to_version (src/mcp/tools/gtm.tools.ts).
 */
export async function resolvePublishCredential(_propertyAlias: string): Promise<ResolvedGtmCredential> {
  if (usesStape()) return { source: 'stape', userId: desktopUserId() };
  return { source: 'service_account' };
}

/**
 * providerId del Client de OAuth dedicado a administrar permisos de GTM
 * por-organización (ver src/auth/auth.ts, `genericOAuth`) — separado del
 * Client de login para que sus scopes nunca se mezclen (Google
 * `include_granted_scopes` + `linkSocial` de Better Auth pisando la misma
 * fila `account`, ver el comentario de cabecera de auth.ts). Sin las env
 * vars del Client dedicado configuradas, el camino heredado sigue siendo el
 * Client de login (`'google'`) — ver `findMostRecentGtmAdminAccount`.
 */
export const ORG_ADMIN_PROVIDER_ID = 'gtm-org-admin';

/**
 * La cuenta de Google MÁS RECIENTE del usuario que sirva para administrar
 * permisos de GTM — mira los dos providers posibles a la vez: el dedicado
 * (`ORG_ADMIN_PROVIDER_ID`) y el de login (`'google'`, camino heredado
 * mientras el Client dedicado no esté configurado).
 * Usada por `POST /api/organizations/active/google-connection`
 * (src/gtm/organization-google-connection-routes.ts) para "reclamar", para
 * la organización activa, la cuenta que el admin acaba de autorizar.
 */
export async function findMostRecentGtmAdminAccount(userId: string) {
  const [row] = await db
    .select()
    .from(account)
    .where(and(eq(account.userId, userId), inArray(account.providerId, [ORG_ADMIN_PROVIDER_ID, 'google'])))
    .orderBy(desc(account.updatedAt))
    .limit(1);
  return row ?? null;
}

/**
 * Credencial a partir de una fila `account` YA CONOCIDA — a diferencia de
 * `findMostRecentAccountForProvider` (que busca la cuenta MÁS RECIENTE),
 * esto pide un `accountId` exacto. Hace falta para revocar el acceso en GTM
 * con la cuenta VIEJA justo cuando se está reemplazando por una nueva
 * (`src/gtm/google-account-replacement.ts`) — en ese momento la más reciente
 * ya sería la cuenta nueva, no la que hay que usar para la revocación.
 */
export async function resolveCredentialForAccountRow(accountRow: {
  id: string;
  userId: string;
}): Promise<ResolvedGtmCredential> {
  const { auth } = await import('../auth/auth.js');
  // Mejor esfuerzo (ver comentario de revokeAndDisconnectPropertiesForAccount
  // en gtm/google-account-replacement.ts): cualquier fallo al pedir el token
  // — token vencido, cuenta revocada del lado de Google, o el provider
  // 'google' ni siquiera registrado (GOOGLE_OAUTH_CLIENT_ID/SECRET no
  // configuradas) — tiene que degradar a "sin credencial OAuth", nunca
  // tirar. Antes solo se cubría `!tokens.accessToken`; un `getAccessToken`
  // que RECHAZA (better-auth tira `APIError` en varios de estos casos, no
  // solo resuelve con accessToken vacío) rompía este camino de mejor
  // esfuerzo entero, dejando sin borrar la cuenta vieja/al usuario.
  try {
    const tokens = await auth.api.getAccessToken({ body: { accountId: accountRow.id, userId: accountRow.userId } });
    if (!tokens.accessToken) return { source: 'service_account' };
    return { source: 'oauth', accessToken: tokens.accessToken, accountId: accountRow.id };
  } catch {
    return { source: 'service_account' };
  }
}
