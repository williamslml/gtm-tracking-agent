/**
 * "Una sola cuenta general de Google por usuario, nunca dos" — pedido
 * explícito del usuario tras confirmar el diseño en la conversación: vincular
 * una cuenta de Google DISTINTA a la ya vinculada (`providerId='google'`)
 * NO la reemplaza sola (ver el comentario largo de
 * `findMostRecentAccountForProvider` en credentials.ts — Better Auth crea
 * una fila NUEVA, no colapsa). Esto es lo que hace ese reemplazo real:
 *
 * 1. Revoca de verdad, en GTM, el acceso de las Service Accounts sobre
 *    cada propiedad que se había configurado con la cuenta VIEJA
 *    (`gtm_properties.grantedViaAccountId`) — usando el token de la cuenta
 *    VIEJA, el único momento en que todavía es válido para hacerlo.
 * 2. Marca esas propiedades como desconectadas (estado real: sin permiso
 *    vigente en GTM).
 * 3. Borra la fila `account` vieja — nunca quedan dos cuentas de Google
 *    vinculadas al mismo tiempo.
 *
 * Mejor esfuerzo sobre GTM en el paso 1, igual que `disconnectPropertyWithRevoke`
 * — un fallo ahí no debe impedir que la cuenta vieja se borre igual (nunca
 * bloquear el reemplazo de cuenta por un fallo externo).
 *
 * **Acotado a la organización activa** (mejora encontrada investigando
 * mejores prácticas de multi-tenancy: la credencial de integración debería
 * estar scopeada por organización, no compartida por usuario entre todas —
 * mismo criterio que Slack Apps/GitHub Apps). Reemplazar/desvincular tu
 * cuenta de Google para arreglar el acceso de UNA organización ya no
 * desconecta de paso las propiedades de TODAS tus otras organizaciones —
 * solo las de la organización activa en ese momento se desconectan y
 * revocan de verdad; las demás quedan conectadas, con su acceso real en GTM
 * intacto (se revoca recién si alguien las desconecta a mano más adelante,
 * con la cuenta de Google que sea la actual en ESE momento). Soltar la
 * referencia `granted_via_account_id` sí sigue siendo GLOBAL (todas las
 * organizaciones) — es obligatorio, no opcional: la cuenta vieja se borra
 * siempre, y esa columna no tiene `ON DELETE SET NULL` real a nivel SQLite
 * (ver más abajo), así que cualquier fila que la siga referenciando hace
 * chocar el DELETE contra la foreign key, sin importar su organización.
 */
import { and, desc, eq, isNull, ne } from 'drizzle-orm';
import { db } from '../db/client.js';
import { account, gtmProperties, organizationGoogleConnections, session } from '../db/schema.js';
import { childLogger } from '../lib/logger.js';
import { getAgentServiceAccountEmail, getGtmClientForCredential, getPublishServiceAccountEmail } from './client.js';
import { resolveCredentialForAccountRow } from './credentials.js';
import { revokeAndDisconnectOrganizationProperties } from './organization-google-connection-revoke.js';

const log = childLogger('gtm.google-account-replacement');

export interface CreatedAccount {
  id: string;
  userId: string;
  providerId: string;
}

/**
 * Llamado desde `databaseHooks.account.create.after` (src/auth/auth.ts) —
 * `newAccount` es la fila recién creada. Si el provider no es 'google', o
 * si es la ÚNICA fila 'google' del usuario (primera vez que conecta), no
 * hay nada que reemplazar.
 *
 * Este hook de Better Auth no recibe el request/sesión que disparó el
 * `linkSocial` (limitación real de `databaseHooks`, no algo que se pueda
 * evitar) — la organización activa se resuelve buscando la sesión más
 * reciente de este usuario. Es un heurístico, no una garantía exacta: si
 * alguien tiene 2 sesiones activas en 2 dispositivos con organizaciones
 * distintas justo en el momento de vincular, se usa la que se actualizó
 * hace menos tiempo. Caso raro, aceptado a propósito en vez de sumar un
 * mecanismo nuevo (cookie/query param) solo para cubrirlo.
 */
export async function handleGoogleAccountReplaced(newAccount: CreatedAccount): Promise<void> {
  if (newAccount.providerId !== 'google') return;

  const oldAccounts = await db
    .select()
    .from(account)
    .where(and(eq(account.userId, newAccount.userId), eq(account.providerId, 'google'), ne(account.id, newAccount.id)));
  if (oldAccounts.length === 0) return;

  const [mostRecentSession] = await db
    .select()
    .from(session)
    .where(eq(session.userId, newAccount.userId))
    .orderBy(desc(session.updatedAt));
  const activeOrganizationId = mostRecentSession?.activeOrganizationId ?? undefined;

  for (const oldAccount of oldAccounts) {
    await revokeAndDisconnectPropertiesForAccount(oldAccount.id, oldAccount.userId, activeOrganizationId);
    await db.delete(account).where(eq(account.id, oldAccount.id));
    log.info(
      { userId: newAccount.userId, oldAccountId: oldAccount.id, newAccountId: newAccount.id },
      'cuenta de Google reemplazada — la vieja se borró'
    );
  }
}

/**
 * También la usa `POST /api/auth-extra/google-account/unlink`
 * (src/auth/google-account-routes.ts) — desvincular sin reemplazo es el
 * mismo caso de fondo que reemplazar por otra cuenta: la cuenta que
 * respaldaba el permiso en GTM de esas propiedades deja de existir, así que
 * hay que revocar/desconectar ANTES de que better-auth borre la fila
 * `account` (mismo choque de foreign key que motivó el fix de más abajo si
 * no se hace en este orden).
 *
 * `organizationId` acota qué propiedades se desconectan/revocan de verdad
 * (ver comentario de cabecera del archivo) — sin él, el alcance es TODAS las
 * organizaciones del usuario (usado por `auth/unverified-account-cleanup.ts`,
 * que borra al usuario entero y no tiene ningún concepto de "organización
 * activa" en ese contexto).
 */
export async function revokeAndDisconnectPropertiesForAccount(
  oldAccountId: string,
  userId: string,
  organizationId?: string
): Promise<void> {
  // Camino de la conexión POR ORGANIZACIÓN (ARCHITECTURE.md 13.7): si esta
  // cuenta es la conexión de Google de alguna organización (típicamente una
  // fila heredada del backfill, `providerId='google'`), esa organización
  // pierde el acceso real en GTM apenas se borre la fila `account` de abajo
  // — `organization_google_connections.accountId` cascadea (`ON DELETE
  // CASCADE`), así que la fila de conexión desaparecería en silencio sin
  // revocar nada. Revocar y desconectar ACÁ, mientras el token de la cuenta
  // vieja todavía es válido, antes de que el DELETE la vuelva inútil.
  const [orgConnection] = await db
    .select({ organizationId: organizationGoogleConnections.organizationId })
    .from(organizationGoogleConnections)
    .where(eq(organizationGoogleConnections.accountId, oldAccountId));
  if (orgConnection) {
    await revokeAndDisconnectOrganizationProperties(orgConnection.organizationId);
  }

  // TODAS las que referencian la cuenta vieja, no solo las activas ni solo
  // las de la organización acotada — una propiedad ya desconectada de antes
  // (o de otra organización) también tiene que soltar la referencia, o el
  // DELETE de la cuenta vieja de más abajo choca contra la foreign key (la
  // migración de ALTER TABLE ADD COLUMN no pudo agregar el `ON DELETE SET
  // NULL` a nivel SQLite, así que esto se limpia a mano).
  const properties = await db.select().from(gtmProperties).where(eq(gtmProperties.grantedViaAccountId, oldAccountId));
  if (properties.length === 0) return;

  const stillActive = properties.filter((property) => !property.disconnectedAt);
  const toDisconnect = organizationId
    ? stillActive.filter((property) => property.organizationId === organizationId)
    : stillActive;

  if (toDisconnect.length > 0) {
    const credential = await resolveCredentialForAccountRow({ id: oldAccountId, userId });
    const client = credential.source === 'oauth' ? getGtmClientForCredential(credential) : null;

    for (const property of toDisconnect) {
      if (client) {
        for (const email of [getAgentServiceAccountEmail(), getPublishServiceAccountEmail()]) {
          try {
            await client.revokeContainerPermission(property.accountId, email, property.containerId);
          } catch (error) {
            log.warn(
              { err: error, alias: property.alias, oldAccountId },
              'no se pudo revocar el permiso en GTM al reemplazar la cuenta de Google — la propiedad queda desconectada igual'
            );
          }
        }
      } else {
        log.warn(
          { alias: property.alias, oldAccountId },
          'no se pudo obtener un token vigente de la cuenta vieja para revocar en GTM — la propiedad queda desconectada igual'
        );
      }
    }

    const disconnectWhere = organizationId
      ? and(
          eq(gtmProperties.grantedViaAccountId, oldAccountId),
          isNull(gtmProperties.disconnectedAt),
          eq(gtmProperties.organizationId, organizationId)
        )
      : and(eq(gtmProperties.grantedViaAccountId, oldAccountId), isNull(gtmProperties.disconnectedAt));
    await db.update(gtmProperties).set({ disconnectedAt: new Date() }).where(disconnectWhere);
  }

  // Soltar la referencia a la cuenta vieja en TODAS las propiedades que la
  // tenían, sin importar la organización ni si se desconectaron recién
  // arriba, ya estaban desconectadas de antes, o quedaron conectadas a
  // propósito por estar fuera del alcance de `organizationId` — es
  // obligatorio siempre, ver comentario de cabecera del archivo.
  await db
    .update(gtmProperties)
    .set({ grantedViaAccountId: null })
    .where(eq(gtmProperties.grantedViaAccountId, oldAccountId));
}
