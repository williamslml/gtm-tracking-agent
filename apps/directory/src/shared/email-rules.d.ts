// Tipos de `email-rules.js`. Fuente única en `shared/account-rules/`: no edites las copias.
export declare const MAX_EMAIL_LENGTH: number;
export declare const PERSONAL_EMAIL_BRANDS: readonly string[];
export declare const PERSONAL_EMAIL_DOMAINS: readonly string[];
export type EmailProblem = 'invalid_email' | 'email_domain_not_allowed';
/** Correo normalizado (sin espacios a los lados, NFC, minúsculas, dominio en ASCII), o null si no es válido. */
export declare function normalizeEmail(value: unknown): string | null;
/** Recibe el dominio ya normalizado. */
export declare function isPersonalEmailDomain(domain: string): boolean;
/** `null` si el correo sirve para una cuenta; si no, el código de error. */
export declare function emailProblem(value: unknown): EmailProblem | null;
