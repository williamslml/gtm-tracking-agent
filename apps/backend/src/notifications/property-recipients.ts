/**
 * Destinatarios de los avisos sobre una propiedad (D11): quien tenga
 * `property_access` sobre el alias (cualquier rol) más los owners/admins de la
 * organización dueña, filtrados por la preferencia que corresponda. Nunca
 * aparece alguien de otra organización.
 *
 * La validación de destinatarios vive en el módulo que decide el aviso
 * (`ga4/alerts.ts`, `catalog/validation/notify.ts`), nunca dentro de
 * `notifications/service.ts`, que solo envía.
 */
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { member, notificationPreferences, propertyAccess } from '../db/schema.js';

export type PropertyNotificationPreference = 'notifyGa4Alerts' | 'notifyValidationFailures';

export async function resolvePropertyRecipients(
  propertyAlias: string,
  organizationId: string | null,
  preference: PropertyNotificationPreference
): Promise<string[]> {
  const [viewerRows, orgAdminRows] = await Promise.all([
    db.select({ userId: propertyAccess.userId }).from(propertyAccess).where(eq(propertyAccess.propertyAlias, propertyAlias)),
    organizationId
      ? db
          .select({ userId: member.userId })
          .from(member)
          .where(and(eq(member.organizationId, organizationId), inArray(member.role, ['owner', 'admin'])))
      : Promise.resolve([] as Array<{ userId: string }>),
  ]);

  const userIds = [...new Set([...viewerRows.map((r) => r.userId), ...orgAdminRows.map((r) => r.userId)])];
  if (userIds.length === 0) return [];

  const prefs = await db.select().from(notificationPreferences).where(inArray(notificationPreferences.userId, userIds));
  const emails = new Set<string>();
  for (const pref of prefs) {
    if (!pref[preference]) continue;
    emails.add(pref.email);
    if (pref.secondaryEmail) emails.add(pref.secondaryEmail);
  }
  return [...emails];
}
