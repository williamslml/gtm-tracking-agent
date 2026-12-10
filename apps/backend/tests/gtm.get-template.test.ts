/**
 * gtm_get_template — los campos reales de una plantilla instalada.
 *
 * Sin esto, crear un tag de Meta/TikTok/Bing/Clarity obligaría a inventar los
 * nombres de los campos (prohibido por ARCHITECTURE.md 12.8). Lo que se lee del
 * `templateData` son solo NOMBRES (`data.<campo>`) — el JS de la plantilla
 * jamás se evalúa.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/gtm/client.js', async () => {
  const actual = await vi.importActual<typeof import('../src/gtm/client.js')>('../src/gtm/client.js');
  return { ...actual, getGtmClientForCredential: vi.fn(), getProperty: vi.fn() };
});

import { getGtmClientForCredential, getProperty } from '../src/gtm/client.js';
import { gtm_get_template } from '../src/mcp/tools/gtm.tools.js';

const property = { alias: 'demo', accountId: 'acc1', containerId: 'cont1' } as never;

const TEMPLATE = {
  templateId: '7',
  name: 'Microsoft Clarity - Official',
  galleryReference: {
    owner: 'microsoftclarity',
    repository: 'clarity',
    version: 'sha-1',
    host: 'tagmanager.google.com',
  },
  templateData: `
    const projectId = data.projectId;
    const customId = data.customId;
    const projectIdAgain = data.projectId;
    const unrelated = other.thing;
  `,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getProperty).mockResolvedValue(property as never);
});

describe('gtm_get_template', () => {
  it('devuelve el origen en la galería y los nombres de campos únicos y ordenados', async () => {
    const client = { getTemplate: vi.fn().mockResolvedValue(TEMPLATE) };
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    const result = await gtm_get_template('demo', 'ws1', '7');

    expect(client.getTemplate).toHaveBeenCalledWith(property, 'ws1', '7');
    expect(result.name).toBe('Microsoft Clarity - Official');
    expect(result.gallery).toMatchObject({ galleryOwner: 'microsoftclarity', gallerySha: 'sha-1' });
    expect(result.fields).toEqual(['customId', 'projectId']);
  });

  it('sin templateData devuelve una lista de campos vacía (no rompe)', async () => {
    const client = { getTemplate: vi.fn().mockResolvedValue({ templateId: '9', name: 'X' }) };
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    const result = await gtm_get_template('demo', 'ws1', '9');

    expect(result.fields).toEqual([]);
    expect(result.gallery).toMatchObject({ galleryOwner: null, galleryRepository: null });
  });
});
