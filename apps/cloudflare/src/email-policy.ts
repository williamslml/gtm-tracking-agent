import { ServiceError } from './http.js';
import { emailProblem } from './shared/email-rules.js';

/**
 * Solo Gmail y correos de empresa. La regla vive en `shared/email-rules.js`, copia
 * de `shared/account-rules/` en la raíz: es la misma en el directorio, el escritorio
 * y la interfaz.
 */
export function assertEmailAllowed(email: string): void {
  if (emailProblem(email) === 'email_domain_not_allowed') throw new ServiceError('email_domain_not_allowed', 400);
}
