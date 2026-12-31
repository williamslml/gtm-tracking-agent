/**
 * Códigos de vista previa de un environment. El modelo recibe una referencia
 * que solo sirve dentro de este proceso; el código real no sale de aquí.
 */
import { randomUUID } from 'node:crypto';
import { AppError } from '../lib/errors.js';

const PREFIX = 'ref-';
const MAX = 50;
const codes = new Map<string, string>();

export function hideCode(code: string): string {
  const reference = `${PREFIX}${randomUUID()}`;
  codes.set(reference, code);
  if (codes.size > MAX) codes.delete(codes.keys().next().value!);
  return reference;
}

export function revealCode(reference: string): string {
  const code = codes.get(reference);
  if (!code)
    throw new AppError(
      'VALIDATION_ERROR',
      'Esa referencia de vista previa ya no sirve. Pide otra con gtm_bind_qa_environment.'
    );
  return code;
}
