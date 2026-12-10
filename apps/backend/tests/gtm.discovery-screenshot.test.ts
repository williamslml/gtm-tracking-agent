/**
 * resolveDiscoveryScreenshot (src/gtm/discovery-screenshot.ts) — resuelve la
 * foto tomada al DESCUBRIR el elemento (nunca en QA, ver plan de evidencia
 * visual) a partir del sessionId de browser_find_element o el pickId de
 * browser_request_manual_pick. Nunca lanza: cualquier id vencido,
 * inexistente o de otra propiedad simplemente no produce foto.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

/** El link del pick ahora va firmado (ver browser/qa-links.ts). */
beforeEach(() => {
  process.env.QA_LINK_SECRET = 'secreto-de-test-para-hmac';
});

vi.mock('../src/config/app.js', () => ({ APP_PUBLIC_URL: 'https://app.ejemplo.com', APP_NAME: 'GTM Tracking Agent' }));
// Sin DNS real: la guarda SSRF tiene sus propias pruebas.
vi.mock('../src/lib/ssrf-guard.js', () => ({ assertPublicHttpUrl: vi.fn().mockResolvedValue(undefined) }));

import { resolveDiscoveryScreenshot } from '../src/gtm/discovery-screenshot.js';
import { createElementPick, consumeElementPick } from '../src/browser/element-picks.js';
import { findElement, resetSessionsForTests } from '../src/browser/runner.js';

/** Mismo fake mínimo que browser.runner.test.ts, acá solo para el camino automático de resolveDiscoveryScreenshot. */
function fakeElementFoundPage() {
  const locator = {
    boundingBox: vi.fn().mockResolvedValue({ x: 10, y: 10, width: 50, height: 20 }),
    evaluate: vi.fn().mockResolvedValue({
      tagName: 'button',
      individualSelector: '#cta-cotizar',
      componentSignature: null,
      relativeSelector: 'button',
      section: null,
    }),
    isVisible: vi.fn().mockResolvedValue(true),
    textContent: vi.fn().mockResolvedValue('Cotizar'),
    getAttribute: vi.fn().mockResolvedValue(null),
  };
  const discoveryLocator = {
    boundingBox: vi.fn().mockResolvedValue({ x: 10, y: 10, width: 50, height: 20 }),
    evaluate: vi.fn().mockResolvedValue(undefined),
  };
  (discoveryLocator as unknown as { first: () => typeof discoveryLocator }).first = () => discoveryLocator;
  return {
    on: vi.fn(),
    goto: vi.fn().mockResolvedValue(undefined),
    getByRole: vi.fn((role: string) => ({ all: vi.fn().mockResolvedValue(role === 'button' ? [locator] : []) })),
    viewportSize: vi.fn().mockReturnValue({ width: 1280, height: 720 }),
    locator: vi.fn().mockReturnValue(discoveryLocator),
    addStyleTag: vi.fn().mockResolvedValue(undefined),
    addScriptTag: vi.fn().mockResolvedValue(undefined),
    screenshot: vi.fn().mockResolvedValue(Buffer.from('foto-automatica')),
  };
}

describe('resolveDiscoveryScreenshot', () => {
  it('sin ningún id, devuelve null', async () => {
    await expect(resolveDiscoveryScreenshot('demo')).resolves.toBeNull();
  });

  it('discoverySessionId desconocido (sesión vencida/inexistente) devuelve null, nunca lanza', async () => {
    await expect(resolveDiscoveryScreenshot('demo', 'sesion-inexistente')).resolves.toBeNull();
  });

  it('discoveryPickId de un pick sin resolver (o sin screenshot) devuelve null', async () => {
    const { id } = await createElementPick({
      propertyAlias: 'demo',
      baseUrl: 'https://ejemplo.com',
      triggerType: 'click',
      purpose: 'discover',
      requestedBy: 'user-1',
    });

    await expect(resolveDiscoveryScreenshot('demo', undefined, id)).resolves.toBeNull();
  });

  it('discoveryPickId con screenshot y misma propertyAlias devuelve la foto con source "manual"', async () => {
    const { id } = await createElementPick({
      propertyAlias: 'demo',
      baseUrl: 'https://ejemplo.com',
      triggerType: 'click',
      purpose: 'discover',
      requestedBy: 'user-1',
    });
    await consumeElementPick(id, { section: { tagName: 'header' } }, 'Zm90bw==');

    const resolved = await resolveDiscoveryScreenshot('demo', undefined, id);

    expect(resolved).toMatchObject({ screenshot: 'Zm90bw==', source: 'manual' });
  });

  it('discoveryPickId de OTRA propiedad se ignora — nunca cruza evidencia entre propiedades', async () => {
    const { id } = await createElementPick({
      propertyAlias: 'otra-propiedad',
      baseUrl: 'https://ejemplo.com',
      triggerType: 'click',
      purpose: 'discover',
      requestedBy: 'user-1',
    });
    await consumeElementPick(id, { ok: true }, 'Zm90bw==');

    await expect(resolveDiscoveryScreenshot('demo', undefined, id)).resolves.toBeNull();
  });

  it('un pickId inexistente devuelve null, nunca lanza', async () => {
    await expect(resolveDiscoveryScreenshot('demo', undefined, 'no-existe')).resolves.toBeNull();
  });

  it('discoverySessionId de una sesión con foto (browser_find_element automático) devuelve la foto con source "automatic"', async () => {
    const page = fakeElementFoundPage();
    const browser = { newContext: vi.fn().mockResolvedValue({ newPage: vi.fn().mockResolvedValue(page) }), close: vi.fn() };
    const launcher = vi.fn().mockResolvedValue(browser);

    const { sessionId } = await findElement('https://ejemplo.com', 'el botón de Cotizar', 'single', launcher);

    const resolved = await resolveDiscoveryScreenshot('demo', sessionId);

    expect(resolved).toMatchObject({ screenshot: Buffer.from('foto-automatica').toString('base64'), source: 'automatic' });
    resetSessionsForTests();
  });
});
