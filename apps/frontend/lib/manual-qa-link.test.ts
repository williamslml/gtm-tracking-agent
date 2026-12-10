/**
 * El link de QA manual ya NO se arma en el navegador: lo firma el backend
 * (`browser/qa-links.ts`) y este helper solo lo pide. La cobertura de la
 * firma, el vencimiento y el rechazo de payloads manipulados vive en
 * `apps/backend/tests/browser.qa-links.test.ts`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { api } from './api-client';
import { requestManualQaLink } from './manual-qa-link';

vi.mock('./api-client', () => ({ api: { post: vi.fn() } }));

beforeEach(() => {
  vi.clearAllMocks();
});

describe('requestManualQaLink', () => {
  it('pide el link firmado al backend con la config del evento y la URL del sitio', async () => {
    vi.mocked(api.post).mockResolvedValue({ link: 'https://ejemplo.com/?tracker_qa=firmado', expiresAt: '2026-01-01T00:00:00.000Z' });

    const link = await requestManualQaLink({
      propertyAlias: 'demo',
      baseUrl: 'https://ejemplo.com/checkout',
      expectedEvent: 'custom.track',
      eventConfig: { id: 'evt-1', name: 'Click en comprar', trigger: 'click', selector: '#btn-comprar' },
    });

    expect(link).toBe('https://ejemplo.com/?tracker_qa=firmado');
    expect(api.post).toHaveBeenCalledWith('/qa-links', {
      propertyAlias: 'demo',
      baseUrl: 'https://ejemplo.com/checkout',
      expectedEvent: 'custom.track',
      eventConfig: { id: 'evt-1', name: 'Click en comprar', trigger: 'click', selector: '#btn-comprar' },
    });
  });

  it('propaga el error si el backend rechaza (nunca devuelve un link sin firmar)', async () => {
    vi.mocked(api.post).mockRejectedValue(new Error('QA_LINK_SECRET no está configurada'));

    await expect(
      requestManualQaLink({
        propertyAlias: 'demo',
        baseUrl: 'https://ejemplo.com',
        expectedEvent: 'custom.track',
        eventConfig: { id: 'evt-1' },
      })
    ).rejects.toThrow(/QA_LINK_SECRET/);
  });
});
