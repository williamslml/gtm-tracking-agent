/**
 * Heurística compartida de bloqueo externo (`src/browser/external-block.ts`)
 * — extraída de `qa/failure-classifier.ts` para que `findElement`
 * (`runner.ts`) la reuse sin duplicar el regex. Casos puros, sin Playwright.
 */
import { describe, it, expect } from 'vitest';
import { describeUnreachable, looksLikeExternalBlock, pageError } from '../src/browser/external-block.js';

describe('looksLikeExternalBlock', () => {
  it.each([
    'Please complete the CAPTCHA to continue',
    'Are you a human? Verify you are a human before continuing',
    'Unusual traffic detected from your network',
    'Access denied',
    'Forbidden',
    'Checking your browser before accessing the site',
    'Attention Required! | Cloudflare',
    'net::ERR_CONNECTION_RESET',
    'page.goto: Timeout 30000ms exceeded',
  ])('detecta bloqueo en: %s', (message) => {
    expect(looksLikeExternalBlock(message)).toBe(true);
  });

  it.each([
    'selector not found',
    'Timeout waiting for function to return dataLayer',
    'undefined is not a function',
    "locator.click: Timeout 5000ms exceeded.\nCall log:\n  - waiting for locator('#captcha-form .forbidden')",
    'locator.click: <div class="cloudflare">Access denied</div> intercepts pointer events',
    'page.goto: net::ERR_CERT_DATE_INVALID at https://captcha.ejemplo.com/',
    'page.goto: net::ERR_NAME_NOT_RESOLVED',
    '',
  ])('no confunde un mensaje sin señales de bloqueo: %s', (message) => {
    expect(looksLikeExternalBlock(message)).toBe(false);
  });
});

describe('página que no abre por otra causa', () => {
  it.each([
    ['page.goto: net::ERR_INTERNET_DISCONNECTED at https://sitio.com/', true, /conexión a internet/],
    ['No se pudo resolver el dominio "sitoi.com".', true, /dirección esté bien escrita/],
    ['page.goto: net::ERR_CERT_DATE_INVALID at https://sitio.com/', false, /certificado/],
    ['page.goto: net::ERR_TOO_MANY_REDIRECTS at https://sitio.com/', false, /redirige/],
    ['"10.0.0.1" es una dirección IP privada. No se admite.', false, /página pública/],
    ['Protocolo no permitido en "file:///x": solo se admite http/https.', false, /página pública/],
    ['page.goto: net::ERR_ABORTED at https://sitio.com/', true, /no terminó de abrir/],
  ])('%s', (message, isTransient, reason) => {
    expect(describeUnreachable(message)).toEqual({ reason: expect.stringMatching(reason), isTransient });
    expect((pageError(new Error(message)) as Error).message).toMatch(reason);
  });

  it('un bloqueo o cualquier otro error no cuenta', () => {
    for (const message of ['page.goto: Timeout 30000ms exceeded.', 'Access denied', 'locator.click: Timeout 5000ms'])
      expect(describeUnreachable(message)).toBeNull();
    const other = new Error('otro');
    expect(pageError(other)).toBe(other);
    expect((pageError(new Error('page.goto: Timeout 30000ms exceeded.')) as Error).message).toMatch(/no respondió/);
  });
});
