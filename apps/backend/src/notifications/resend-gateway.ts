/**
 * Única implementación concreta de EmailGateway en este proyecto. Es el
 * único archivo del sistema que importa el SDK de Resend — ver
 * CONVENTIONS.md, regla de nomenclatura, y TECH_STACK.md sección 3.5.
 */
import { Resend } from 'resend';
import { AppError } from '../lib/errors.js';
import { childLogger } from '../lib/logger.js';
import type { EmailGateway, SendEmailInput } from './email-gateway.js';

const log = childLogger('notifications.resend-gateway');

let cachedClient: Resend | null = null;

function resolveClient(): Resend {
  if (cachedClient) return cachedClient;
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    throw new AppError('CONFIG_ERROR', 'RESEND_API_KEY no está configurada (ver ENVIRONMENT.md)');
  }
  cachedClient = new Resend(apiKey);
  return cachedClient;
}

export class ResendEmailGateway implements EmailGateway {
  async sendEmail(input: SendEmailInput): Promise<void> {
    const from = process.env.NOTIFICATIONS_FROM_EMAIL;
    if (!from) {
      throw new AppError('CONFIG_ERROR', 'NOTIFICATIONS_FROM_EMAIL no está configurada (ver ENVIRONMENT.md)');
    }

    const { error } = await resolveClient().emails.send({
      from,
      to: input.to,
      subject: input.subject,
      react: input.react,
    });

    if (error) {
      throw new AppError('EXTERNAL_SERVICE_ERROR', `No se pudo enviar el email "${input.subject}": ${error.message}`);
    }
    log.info({ to: input.to, subject: input.subject }, 'email enviado');
  }
}

let cachedGateway: EmailGateway | null = null;

export function getEmailGateway(): EmailGateway {
  if (!cachedGateway) cachedGateway = new ResendEmailGateway();
  return cachedGateway;
}

/** Sólo para tests. */
export function resetEmailGatewayForTests(): void {
  cachedGateway = null;
  cachedClient = null;
}
