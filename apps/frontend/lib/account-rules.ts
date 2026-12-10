/**
 * Reglas de la cuenta de escritorio, iguales a las del proceso principal y del
 * espacio. Aquí solo sirven para avisar antes de enviar: quien decide es el
 * proceso principal. La regla del correo es la copia de `shared/account-rules/`
 * (`lib/shared/email-rules.js`), la misma en el Worker, el directorio y el escritorio.
 */
import { emailProblem as sharedEmailProblem, normalizeEmail as sharedNormalizeEmail, type EmailProblem } from './shared/email-rules';

export type { EmailProblem };

export const MIN_PASSWORD_LENGTH = 10;

/**
 * Correo normalizado (NFC, minúsculas, dominio en ASCII). Si no es un correo
 * válido devuelve el texto recortado en minúsculas, para no perder lo escrito.
 */
export const normalizeEmail = (email: string): string => sharedNormalizeEmail(email) ?? email.trim().normalize('NFC').toLowerCase();

/** `null` si el correo se puede usar; si no, el motivo. */
export const emailProblem = (email: string): EmailProblem | null => sharedEmailProblem(email);

export const isPasswordLongEnough = (password: string): boolean => password.length >= MIN_PASSWORD_LENGTH;
