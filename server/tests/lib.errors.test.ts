/** wrapGtmError: qué pasó y qué hacer, en palabras de la persona. El detalle técnico queda para el registro. */
import { describe, expect, it } from 'vitest';
import { AppError, wrapGtmError } from '../src/lib/errors.js';

const CONTEXT = 'updateTag(sitio, 12)';

describe('wrapGtmError', () => {
  it.each([
    [429, 'GTM_QUOTA_EXCEEDED', /Espera un minuto/, true],
    [404, 'GTM_NOT_FOUND', /ya no está en Tag Manager.*Vuelve a listar/, false],
    [409, 'GTM_CONFLICT', /cambió en Tag Manager.*Vuelve a leerlo/, false],
    [403, 'GTM_PERMISSION_DENIED', /No tienes permiso suficiente.*Admin/, false],
  ])('un %i dice la causa y la salida, sin la función ni el detalle de Google', (code, kind, message, retryable) => {
    const googleError = { code, response: { data: { error: { message: 'Raw detail' } } } };
    const wrapped = wrapGtmError(googleError, CONTEXT);
    expect(wrapped).toMatchObject({ code: kind, retryable, context: CONTEXT, cause: googleError });
    expect(wrapped.message).toMatch(message);
    expect(wrapped.message).not.toMatch(/updateTag|Raw detail/);
  });

  it.each([
    ['el mensaje anidado de googleapis', { response: { data: { error: { message: 'Invalid name' } } } }],
    ['la lista de errores anterior', { errors: [{ message: 'Invalid name' }] }],
    ['el mensaje simple', new Error('Invalid name')],
  ])('lo que no se reconoce incluye %s', (_name, error) => {
    const wrapped = wrapGtmError(Object.assign(error, { code: 400 }), CONTEXT);
    expect(wrapped.code).toBe('GTM_API_ERROR');
    expect(wrapped.message).toContain('Respondió: «Invalid name»');
    expect(wrapped.message).not.toContain('updateTag');
  });

  it('sin detalle, igual ofrece una salida', () => {
    expect(wrapGtmError({ code: 500 }, CONTEXT).message).toMatch(/no completó la operación\. Inténtalo nuevamente/);
  });

  it('el detalle va corto y sin credenciales', () => {
    const { message } = wrapGtmError(new Error(`access_token=ya29.abcdefgh12345678 ${'x'.repeat(900)}`), CONTEXT);
    expect(message).not.toContain('ya29');
    expect(message.length).toBeLessThan(400);
  });

  it('un error que ya explica la salida pasa sin cambios', () => {
    const reconnect = new AppError('GTM_PERMISSION_DENIED', 'La conexión venció. Conecta tu cuenta.');
    expect(wrapGtmError(reconnect, CONTEXT)).toBe(reconnect);
  });
});
