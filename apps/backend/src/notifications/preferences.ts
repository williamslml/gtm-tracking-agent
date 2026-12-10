/**
 * Preferencias de notificación por usuario — ver DATABASE.md,
 * `notification_preferences`. El aviso de rollback nunca es configurable
 * (ver ARCHITECTURE.md 17.4), por eso no hay un campo para eso acá.
 */
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { notificationPreferences } from '../db/schema.js';

export interface NotificationPreferences {
  userId: string;
  email: string;
  /** Segundo destinatario opcional — recibe los mismos avisos que `email`, no es un fallback por rebote (ver service.ts). */
  secondaryEmail: string | null;
  notifyApprovalReady: boolean;
  notifyPublished: boolean;
  /** Monitoreo GA4, Fase 4 (D11) — default ON, mismo criterio que las dos de arriba. */
  notifyGa4Alerts: boolean;
  /** Validación en vivo del Catálogo: un evento publicado falló. Default ON. */
  notifyValidationFailures: boolean;
}

const DEFAULTS = { notifyApprovalReady: true, notifyPublished: true, notifyGa4Alerts: true, notifyValidationFailures: true };

export async function getNotificationPreferences(userId: string): Promise<NotificationPreferences | null> {
  const [row] = await db.select().from(notificationPreferences).where(eq(notificationPreferences.userId, userId));
  return (row as NotificationPreferences) ?? null;
}

/** Crea con defaults si no existía, o actualiza los campos provistos. */
export async function upsertNotificationPreferences(input: {
  userId: string;
  email: string;
  secondaryEmail?: string | null;
  notifyApprovalReady?: boolean;
  notifyPublished?: boolean;
  notifyGa4Alerts?: boolean;
  notifyValidationFailures?: boolean;
}): Promise<NotificationPreferences> {
  const existing = await getNotificationPreferences(input.userId);

  const values = {
    userId: input.userId,
    email: input.email,
    secondaryEmail: input.secondaryEmail !== undefined ? input.secondaryEmail : (existing?.secondaryEmail ?? null),
    notifyApprovalReady: input.notifyApprovalReady ?? existing?.notifyApprovalReady ?? DEFAULTS.notifyApprovalReady,
    notifyPublished: input.notifyPublished ?? existing?.notifyPublished ?? DEFAULTS.notifyPublished,
    notifyGa4Alerts: input.notifyGa4Alerts ?? existing?.notifyGa4Alerts ?? DEFAULTS.notifyGa4Alerts,
    notifyValidationFailures:
      input.notifyValidationFailures ?? existing?.notifyValidationFailures ?? DEFAULTS.notifyValidationFailures,
  };

  await db
    .insert(notificationPreferences)
    .values(values)
    .onConflictDoUpdate({ target: notificationPreferences.userId, set: values });

  return values;
}
