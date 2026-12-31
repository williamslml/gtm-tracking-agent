/** Campos reales de una plantilla instalada. Solo se leen nombres; su código nunca se evalúa. */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/gtm/client.js', async () => {
  const actual = await vi.importActual<typeof import('../src/gtm/client.js')>('../src/gtm/client.js');
  return { ...actual, getGtmClient: vi.fn(), getProperty: vi.fn() };
});

import { getGtmClient, getProperty } from '../src/gtm/client.js';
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
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    const result = await gtm_get_template('demo', 'ws1', '7');

    expect(client.getTemplate).toHaveBeenCalledWith(property, 'ws1', '7');
    expect(result.name).toBe('Microsoft Clarity - Official');
    expect(result.gallery).toMatchObject({ galleryOwner: 'microsoftclarity', gallerySha: 'sha-1' });
    expect(result.fields).toEqual(['customId', 'projectId']);
  });

  it('lee los campos declarados de la plantilla, no las respuestas a GTM', async () => {
    const templateData = [
      '___INFO___',
      '',
      '{}',
      '',
      '___TEMPLATE_PARAMETERS___',
      '',
      JSON.stringify([
        { type: 'TEXT', name: 'pixelId' },
        { type: 'GROUP', name: 'avanzado', subParams: [{ type: 'CHECKBOX', name: 'debug' }] },
        { type: 'LABEL', name: 'ayuda' },
      ]),
      '',
      '___SANDBOXED_JS_FOR_WEB_TEMPLATE___',
      '',
      'log(data.pixelId); data.gtmOnSuccess();',
    ].join('\r\n');
    const client = { getTemplate: vi.fn().mockResolvedValue({ ...TEMPLATE, templateData }) };
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    expect((await gtm_get_template('demo', 'ws1', '7')).fields).toEqual(['debug', 'pixelId']);
    client.getTemplate.mockResolvedValue({ ...TEMPLATE, templateData: 'data.pixelId; data.gtmOnFailure();' });
    expect((await gtm_get_template('demo', 'ws1', '7')).fields).toEqual(['pixelId']);
  });

  it('sin templateData devuelve una lista de campos vacía (no rompe)', async () => {
    const client = { getTemplate: vi.fn().mockResolvedValue({ templateId: '9', name: 'X' }) };
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    const result = await gtm_get_template('demo', 'ws1', '9');

    expect(result.fields).toEqual([]);
    expect(result.gallery).toMatchObject({ galleryOwner: null, galleryRepository: null });
  });
});
