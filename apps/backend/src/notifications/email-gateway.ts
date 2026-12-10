/**
 * Interfaz genérica de envío de email — ver CONVENTIONS.md, regla de
 * nomenclatura: ningún nombre de proveedor de infraestructura visible acá.
 * Solo la implementación concreta (src/notifications/resend-gateway.ts)
 * importa el SDK real; si el día de mañana cambia el proveedor, el cambio
 * queda contenido a ese único archivo.
 */
import type { ReactElement } from 'react';

export interface SendEmailInput {
  to: string | string[];
  subject: string;
  react: ReactElement;
}

export interface EmailGateway {
  sendEmail(input: SendEmailInput): Promise<void>;
}
