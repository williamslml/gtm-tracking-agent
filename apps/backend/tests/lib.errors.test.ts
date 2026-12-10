/**
 * wrapGtmError (src/lib/errors.ts) — gap real encontrado por el usuario:
 * "grantContainerPermission(...): error de la API de GTM" no decía nada del
 * motivo real. googleapis anida el mensaje real de Google en
 * error.response.data.error.message (o error.errors[0].message en libs más
 * viejas) — el mensaje final ahora tiene que incluir ese detalle, no solo la
 * frase genérica.
 */
import { describe, it, expect } from 'vitest';
import { wrapGtmError } from '../src/lib/errors.js';

describe('wrapGtmError', () => {
  it('incluye el mensaje real de Google cuando viene en response.data.error.message', () => {
    const googleError = { code: 400, response: { data: { error: { message: 'Invalid container reference' } } } };
    const wrapped = wrapGtmError(googleError, 'grantContainerPermission(123, sa@example.com)');
    expect(wrapped.code).toBe('GTM_API_ERROR');
    expect(wrapped.message).toBe('grantContainerPermission(123, sa@example.com): Invalid container reference');
    expect(wrapped.cause).toBe(googleError);
  });

  it('un 403 se clasifica como GTM_PERMISSION_DENIED, con un mensaje corto y claro (sin el prefijo técnico de contexto ni el detalle crudo de Google — gap real reportado: "es muy largo")', () => {
    const googleError = {
      code: 403,
      response: { data: { error: { message: 'The caller does not have permission' } } },
    };
    const wrapped = wrapGtmError(googleError, 'grantContainerPermission(123, sa@example.com)');
    expect(wrapped.code).toBe('GTM_PERMISSION_DENIED');
    expect(wrapped.message).toBe(
      'No tienes permiso suficiente en esa cuenta de Google Tag Manager. Necesitas ser Admin, o tener acceso de Editor o Publish.'
    );
    expect(wrapped.retryable).toBe(false);
    // El detalle crudo de Google no se pierde — queda disponible server-side para debug, solo no se muestra en el toast.
    expect(wrapped.cause).toBe(googleError);
  });

  it('cae al array errors[0].message si no hay response.data.error', () => {
    const googleError = { code: 400, errors: [{ message: 'Invalid request' }] };
    const wrapped = wrapGtmError(googleError, 'ctx');
    expect(wrapped.message).toBe('ctx: Invalid request');
  });

  it('cae al mensaje genérico si el error no trae ningún detalle reconocible', () => {
    const wrapped = wrapGtmError({ code: 500 }, 'ctx');
    expect(wrapped.message).toBe('ctx: error de la API de GTM');
  });

  it('los status especiales (429/404/409) siguen con su mensaje clasificado, no el detalle crudo', () => {
    expect(wrapGtmError({ code: 429, message: 'quota' }, 'ctx').message).toBe('ctx: cuota de la API de GTM excedida');
    expect(wrapGtmError({ code: 404, message: 'not found' }, 'ctx').message).toBe('ctx: recurso no encontrado en GTM');
    expect(wrapGtmError({ code: 409, message: 'conflict' }, 'ctx').message).toBe('ctx: conflicto de estado en GTM');
  });
});
