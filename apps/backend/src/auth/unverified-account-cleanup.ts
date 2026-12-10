/**
 * Borrado real de cuentas creadas por email+contraseña que nunca confirmaron
 * el correo (pedido explícito: "si no confirma en 7 días se borra la
 * cuenta") — ver el banner en apps/frontend/components/verify-email-banner.tsx
 * y `emailVerification` en src/auth/auth.ts. Corre solo desde el cron diario
 * de Inngest (src/qa/inngest-functions.ts), nunca desde una acción de
 * usuario en caliente — mismo criterio que property-cleanup.ts.
 *
 * Borrar un `user` no es un simple `DELETE` — hay tres focos de referencias
 * que no cascadean solas (foreign_keys=ON, better-sqlite3):
 *
 * 1. `gtm_properties.granted_via_account_id` (cuenta de Google vinculada) —
 *    mismo choque de foreign key que el unlink manual (ver
 *    gtm/google-account-replacement.ts): hay que revocar en GTM y soltar la
 *    referencia ANTES de que el `account` de Google cascadee al borrar el
 *    `user`. Alguien puede haberse registrado por email+contraseña y
 *    vinculado Google para GTM sin llegar nunca a confirmar el correo.
 * 2. `property_access` (organizationId/userId, sin cascade) — se limpia vía
 *    los mismos helpers que ya usa el hook de "sacar miembro"/"borrar
 *    organización" (auth/property-access-cleanup.ts), nunca a mano.
 * 3. Organizaciones de las que el usuario es el ÚNICO miembro (el caso
 *    típico: se registró, creó una organización nueva, y nunca confirmó) —
 *    si no se borran, quedan huérfanas con cero miembros para siempre.
 *    Si comparte la organización con alguien más, solo se le saca a él el
 *    acceso — la organización sigue viva.
 *
 * `session`/`account`/`member`/`invitation.inviterId` sí tienen
 * `onDelete: 'cascade'` hacia `user` en el schema — por eso no hace falta
 * borrarlos a mano acá, alcanza con dejar limpio lo que NO cascadea antes de
 * borrar la fila `user`.
 */
import { and, eq, inArray, lt } from 'drizzle-orm';
import { db } from '../db/client.js';
import { account, member, notificationPreferences, organization, user } from '../db/schema.js';
import { childLogger } from '../lib/logger.js';
import { ORG_ADMIN_PROVIDER_ID } from '../gtm/credentials.js';
import { revokeAndDisconnectPropertiesForAccount } from '../gtm/google-account-replacement.js';
import { detachPropertiesOnOrganizationDeleted, revokeAccessOnMemberRemoved } from './property-access-cleanup.js';

const log = childLogger('auth.unverified-account-cleanup');

export const UNVERIFIED_ACCOUNT_RETENTION_DAYS = 7;

async function deleteSolelyOwnedOrGetShared(organizationId: string, userId: string): Promise<void> {
  const members = await db
    .select({ userId: member.userId })
    .from(member)
    .where(eq(member.organizationId, organizationId));
  if (members.length <= 1) {
    await detachPropertiesOnOrganizationDeleted(organizationId);
    await db.delete(organization).where(eq(organization.id, organizationId));
  } else {
    await revokeAccessOnMemberRemoved(organizationId, userId);
  }
}

/**
 * Borra un usuario puntual con toda su limpieza previa. Exportada aparte de
 * `deleteExpiredUnverifiedAccounts` para poder probarla sin depender del
 * corte de 7 días en el test.
 */
export async function deleteUnverifiedUser(userId: string): Promise<void> {
  // 'google' (login, y camino heredado de conexión por-organización) +
  // ORG_ADMIN_PROVIDER_ID (Client dedicado de conexión por-organización,
  // ver organization-google-connection.ts) — sin el segundo, borrar este
  // usuario dejaría una fila `gtm-org-admin` cascadeando la conexión de
  // alguna organización sin revocar nada en GTM primero.
  const googleAccounts = await db
    .select({ id: account.id })
    .from(account)
    .where(and(eq(account.userId, userId), inArray(account.providerId, ['google', ORG_ADMIN_PROVIDER_ID])));
  for (const googleAccount of googleAccounts) {
    await revokeAndDisconnectPropertiesForAccount(googleAccount.id, userId);
  }

  const memberships = await db
    .select({ organizationId: member.organizationId })
    .from(member)
    .where(eq(member.userId, userId));
  for (const membership of memberships) {
    await deleteSolelyOwnedOrGetShared(membership.organizationId, userId);
  }

  await db.delete(notificationPreferences).where(eq(notificationPreferences.userId, userId));
  await db.delete(user).where(eq(user.id, userId));
}

/**
 * Todas las cuentas sin confirmar hace más de `UNVERIFIED_ACCOUNT_RETENTION_DAYS`
 * días — usado por el cron diario. Devuelve los emails borrados para poder
 * loguearlos (nadie más se entera de este borrado si no queda ni un log).
 */
export async function deleteExpiredUnverifiedAccounts(now: Date = new Date()): Promise<string[]> {
  const cutoff = new Date(now.getTime() - UNVERIFIED_ACCOUNT_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const expired = await db
    .select({ id: user.id, email: user.email })
    .from(user)
    .where(and(eq(user.emailVerified, false), lt(user.createdAt, cutoff)));

  for (const { id, email } of expired) {
    await deleteUnverifiedUser(id);
    log.info(
      { email },
      `cuenta sin confirmar hace más de ${UNVERIFIED_ACCOUNT_RETENTION_DAYS} días, borrada definitivamente`
    );
  }
  return expired.map((row) => row.email);
}
