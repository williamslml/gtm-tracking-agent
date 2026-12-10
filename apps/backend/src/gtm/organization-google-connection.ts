/**
 * La conexión de Google de una ORGANIZACIÓN — la que otorga/revoca el
 * permiso de las dos Service Accounts sobre sus contenedores de GTM. Ver el
 * comentario largo de `organizationGoogleConnections` en db/schema.ts para
 * el porqué completo (reabre a propósito "una sola cuenta de Google por
 * usuario, nunca dos") y ARCHITECTURE.md 13.7.
 *
 * Reemplaza a `resolveOwnGoogleCredential` (src/gtm/credentials.ts, ahora
 * eliminada) como el punto que decide con qué credencial otorgar/revocar
 * permisos en GTM — la diferencia central es que acá la clave es la
 * ORGANIZACIÓN, nunca el usuario que ejecuta la acción.
 *
 * A propósito SIN ninguna dependencia de `client.ts`: `client.ts`
 * (`disconnectPropertyWithRevoke`/`reconnectPropertyWithGrant`) importa
 * `resolveOrganizationGoogleCredential(BestEffort)` de ACÁ — si este archivo
 * importara de `client.ts` habría un ciclo estático real entre los dos. La
 * orquestación que sí necesita `client.ts` (revocar TODAS las propiedades de
 * una organización) vive aparte, en `organization-google-connection-revoke.ts`.
 */
import { and, eq, ne } from 'drizzle-orm';
import { db } from '../db/client.js';
import { account, member, organizationGoogleConnections } from '../db/schema.js';
import { AppError } from '../lib/errors.js';
import { MANAGE_USERS_SCOPE, type ResolvedGtmCredential } from './credentials.js';

export interface OrganizationGoogleConnection {
  organizationId: string;
  accountId: string;
  /** Dueño real de la fila `account` — el que va a `getAccessToken`. Puede NO ser quien esté en sesión. */
  accountUserId: string;
  connectedByUserId: string;
  connectedAt: Date;
  /** 'gtm-org-admin' (Client dedicado) o 'google' (heredado del backfill/camino sin Client dedicado configurado). */
  providerId: string;
  isLegacyLoginAccount: boolean;
  /** Email, decodificado del id_token guardado — nunca una llamada en vivo a Google. */
  email: string | null;
  hasManageUsersScope: boolean;
  /** false = quien la conectó ya no es miembro de la organización. Calculado en lectura (join a `member`), sin columna nueva. */
  connectedByIsMember: boolean;
}

export function decodeEmailFromIdToken(idToken: string | null): string | null {
  if (!idToken) return null;
  try {
    const [, payload] = idToken.split('.');
    if (!payload) return null;
    const json = Buffer.from(payload, 'base64url').toString('utf8');
    const claims = JSON.parse(json) as { email?: unknown };
    return typeof claims.email === 'string' ? claims.email : null;
  } catch {
    return null;
  }
}

/** null = la organización todavía no conectó Google. */
export async function getOrganizationGoogleConnection(
  organizationId: string
): Promise<OrganizationGoogleConnection | null> {
  const [row] = await db
    .select({
      organizationId: organizationGoogleConnections.organizationId,
      accountId: organizationGoogleConnections.accountId,
      connectedByUserId: organizationGoogleConnections.connectedByUserId,
      connectedAt: organizationGoogleConnections.connectedAt,
      accountUserId: account.userId,
      providerId: account.providerId,
      idToken: account.idToken,
      scope: account.scope,
    })
    .from(organizationGoogleConnections)
    .innerJoin(account, eq(account.id, organizationGoogleConnections.accountId))
    .where(eq(organizationGoogleConnections.organizationId, organizationId));
  if (!row) return null;

  const [memberRow] = await db
    .select({ id: member.id })
    .from(member)
    .where(and(eq(member.organizationId, organizationId), eq(member.userId, row.connectedByUserId)));

  const grantedScopes = (row.scope ?? '').split(/[,\s]+/).filter(Boolean);
  return {
    organizationId: row.organizationId,
    accountId: row.accountId,
    accountUserId: row.accountUserId,
    connectedByUserId: row.connectedByUserId,
    connectedAt: row.connectedAt,
    providerId: row.providerId,
    isLegacyLoginAccount: row.providerId === 'google',
    email: decodeEmailFromIdToken(row.idToken),
    hasManageUsersScope: grantedScopes.includes(MANAGE_USERS_SCOPE),
    connectedByIsMember: Boolean(memberRow),
  };
}

/**
 * Upsert (PK = organization_id): reconectar y reemplazar son la MISMA
 * operación. Rechaza con un mensaje claro si esa identidad de Google ya es
 * la conexión de OTRA organización (control de duplicados, §4.2 del plan)
 * — antes de chocar contra el UNIQUE de `google_account_id`.
 */
export async function setOrganizationGoogleConnection(
  organizationId: string,
  input: { accountId: string; connectedByUserId: string }
): Promise<OrganizationGoogleConnection> {
  const [accountRow] = await db.select().from(account).where(eq(account.id, input.accountId));
  if (!accountRow) {
    throw new AppError('VALIDATION_ERROR', 'Esa cuenta de Google no existe.');
  }
  const grantedScopes = (accountRow.scope ?? '').split(/[,\s]+/).filter(Boolean);
  if (!grantedScopes.includes(MANAGE_USERS_SCOPE)) {
    throw new AppError(
      'VALIDATION_ERROR',
      'Esa cuenta de Google no tiene permiso para administrar usuarios de GTM. Reconéctala pidiendo ese permiso.'
    );
  }

  const [existingElsewhere] = await db
    .select({ organizationId: organizationGoogleConnections.organizationId })
    .from(organizationGoogleConnections)
    .where(
      and(
        eq(organizationGoogleConnections.googleAccountId, accountRow.accountId),
        ne(organizationGoogleConnections.organizationId, organizationId)
      )
    );
  if (existingElsewhere) {
    throw new AppError(
      'VALIDATION_ERROR',
      'Esa cuenta de Google ya está conectada a otra organización. Usa otra cuenta, o desconéctala primero de la otra organización.'
    );
  }

  const values = {
    organizationId,
    accountId: input.accountId,
    googleAccountId: accountRow.accountId,
    connectedByUserId: input.connectedByUserId,
    connectedAt: new Date(),
  };
  await db
    .insert(organizationGoogleConnections)
    .values(values)
    .onConflictDoUpdate({ target: organizationGoogleConnections.organizationId, set: values });

  const connection = await getOrganizationGoogleConnection(organizationId);
  return connection!;
}

/**
 * Reemplaza a `resolveOwnGoogleCredential(userId)`. El `userId` que va a
 * `getAccessToken` sale SIEMPRE de la fila `account` (`accountUserId`),
 * nunca de la sesión ni de `connectedByUserId` — el admin en sesión puede
 * perfectamente no ser quien conectó la cuenta de la organización, que es
 * justamente el punto de este rediseño. **Nunca pasarle `headers`**: con
 * request/headers presentes, `resolveUserId` de better-auth prefiere el
 * userId de la SESIÓN por sobre el del body y devolvería `ACCOUNT_NOT_FOUND`
 * cuando el admin en sesión no es quien conectó.
 */
export async function resolveOrganizationGoogleCredential(
  organizationId: string | null | undefined
): Promise<ResolvedGtmCredential> {
  if (!organizationId) {
    throw new AppError('VALIDATION_ERROR', 'Elige una organización activa antes de esta acción.');
  }
  const connection = await getOrganizationGoogleConnection(organizationId);
  if (!connection) {
    throw new AppError(
      'VALIDATION_ERROR',
      'Esta organización todavía no conectó una cuenta de Google. Conéctala desde Ajustes.'
    );
  }
  if (!connection.hasManageUsersScope) {
    throw new AppError(
      'VALIDATION_ERROR',
      'La cuenta de Google de esta organización no tiene permiso para administrar usuarios de GTM. Reconéctala pidiendo ese permiso.'
    );
  }

  const { auth } = await import('../auth/auth.js');
  const tokens = await auth.api.getAccessToken({
    body: { accountId: connection.accountId, userId: connection.accountUserId },
  });
  if (!tokens.accessToken) {
    throw new AppError(
      'EXTERNAL_SERVICE_ERROR',
      'No se pudo validar el acceso de esta cuenta de Google. Puede necesitar reautorización.'
    );
  }
  return { source: 'oauth', accessToken: tokens.accessToken, accountId: connection.accountId };
}

/** Mejor esfuerzo, igual que `resolveCredentialForAccountRow`: degrada a `service_account` en vez de lanzar. Para los caminos de revocación/limpieza, donde un fallo nunca debe bloquear la acción. */
export async function resolveOrganizationGoogleCredentialBestEffort(
  organizationId: string | null | undefined
): Promise<ResolvedGtmCredential> {
  try {
    return await resolveOrganizationGoogleCredential(organizationId);
  } catch {
    return { source: 'service_account' };
  }
}
