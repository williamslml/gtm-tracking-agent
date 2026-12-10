/**
 * Aviso por correo cuando un evento publicado falla en la validación en vivo.
 *
 * Se avisa una sola vez por racha de fallos (la primera validación que falla
 * después de una que pasó, o la primera de todas), y no mientras el evento ya
 * se está corrigiendo («Pendiente»): quien lo corrige ya lo sabe. El aviso
 * dentro de la app no depende de esto: el estado «Fallido» y el contador del
 * menú se ven siempre.
 *
 * Destinatarios: acceso a la propiedad u owners/admins de su organización,
 * con la preferencia `notifyValidationFailures` activa (default ON).
 */
import { eq } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { gtmProperties } from '../../db/schema.js';
import { childLogger } from '../../lib/logger.js';
import type { EmailGateway } from '../../notifications/email-gateway.js';
import { resolvePropertyRecipients } from '../../notifications/property-recipients.js';
import { getEmailGateway } from '../../notifications/resend-gateway.js';
import { sendValidationFailedEmail } from '../../notifications/service.js';
import { markFailureNotified, type CatalogEventRow, type ValidationStateRow } from './store.js';

const log = childLogger('catalog.validation.notify');

export function shouldNotifyFailure(state: ValidationStateRow, correctionOpen: boolean): boolean {
  return state.lastOutcome === 'failed' && !state.failureNotifiedAt && !correctionOpen;
}

export async function notifyValidationFailure(
  event: CatalogEventRow,
  reason: string,
  at: Date,
  gateway: EmailGateway = getEmailGateway()
): Promise<{ sent: boolean }> {
  // Se marca antes de enviar: si el correo falla, no se reintenta en cada
  // validación programada (el estado «Fallido» sigue visible en la app).
  await markFailureNotified(event.id, at);
  const [property] = await db
    .select({ organizationId: gtmProperties.organizationId })
    .from(gtmProperties)
    .where(eq(gtmProperties.alias, event.propertyAlias));
  const recipients = await resolvePropertyRecipients(
    event.propertyAlias,
    property?.organizationId ?? null,
    'notifyValidationFailures'
  );
  if (recipients.length === 0) {
    log.info({ propertyAlias: event.propertyAlias, eventName: event.eventName }, 'evento fallido sin destinatarios con el aviso activo');
    return { sent: false };
  }
  try {
    await sendValidationFailedEmail(
      recipients,
      { propertyAlias: event.propertyAlias, eventName: event.eventName, catalogEventId: event.id, reason },
      gateway
    );
    return { sent: true };
  } catch (error) {
    log.error({ err: error, propertyAlias: event.propertyAlias, eventName: event.eventName }, 'no se pudo enviar el aviso de evento fallido');
    return { sent: false };
  }
}
