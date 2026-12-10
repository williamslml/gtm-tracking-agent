/**
 * Heurística compartida de bloqueo externo (`src/browser/external-block.ts`)
 * — extraída de `qa/failure-classifier.ts` para que `findElement`
 * (`runner.ts`) la reuse sin duplicar el regex. Casos puros, sin Playwright.
 */
import { describe, it, expect } from 'vitest';
import { looksLikeExternalBlock } from '../src/browser/external-block.js';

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
    '',
  ])('no confunde un mensaje sin señales de bloqueo: %s', (message) => {
    expect(looksLikeExternalBlock(message)).toBe(false);
  });
});
