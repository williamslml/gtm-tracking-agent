/** Estado de cada plataforma: consentimiento, plantilla de la galería y tag base. Solo lectura. */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/gtm/client.js', async () => {
  const actual = await vi.importActual<typeof import('../src/gtm/client.js')>('../src/gtm/client.js');
  return { ...actual, getGtmClient: vi.fn(), getProperty: vi.fn() };
});

import { getGtmClient, getProperty } from '../src/gtm/client.js';
import { grantPlatformConsent } from '../src/gtm/platform-consents.js';
import { getPlatformsStatus } from '../src/gtm/platform-status.js';

const ALIAS = 'platform-status-test';
const property = { alias: ALIAS, accountId: 'acc1', containerId: 'cont1' } as never;

const GA4_BASE = {
  tagId: '45',
  name: '[Agent] GA4 - Base',
  type: 'googtag',
  parameter: [{ key: 'tagId', value: 'G-EXAMPLE000' }],
};

function fakeClient(overrides: Record<string, unknown> = {}) {
  return {
    listTags: vi.fn().mockResolvedValue([]),
    listTriggers: vi.fn().mockResolvedValue([]),
    listTemplates: vi.fn().mockResolvedValue([]),
    getLiveVersion: vi.fn().mockResolvedValue(null),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getProperty).mockResolvedValue(property as never);
});

describe('getPlatformsStatus', () => {
  it('con una base en pausa y otra activa, no dice que está en pausa', async () => {
    const tags = [
      { ...GA4_BASE, paused: true },
      { ...GA4_BASE, tagId: '46', name: 'Otra base' },
    ];
    vi.mocked(getGtmClient).mockReturnValue(fakeClient({ listTags: vi.fn().mockResolvedValue(tags) }) as never);

    const ga4 = (await getPlatformsStatus(ALIAS, 'ws1')).find((status) => status.platform === 'ga4');
    expect(ga4?.state).not.toBe('paused');
    expect(ga4?.base).toMatchObject({ tagId: '46' });
  });

  it('reporta las 10 plataformas del catálogo', async () => {
    vi.mocked(getGtmClient).mockReturnValue(fakeClient() as never);

    const statuses = await getPlatformsStatus(ALIAS, 'ws1');

    expect(statuses.map((s) => s.platform)).toEqual([
      'ga4',
      'google_ads',
      'floodlight',
      'meta',
      'tiktok',
      'bing',
      'clarity',
      'linkedin',
      'x_ads',
      'custom',
    ]);
  });

  it('sin consentimiento, una plataforma de terceros queda en no-consent (nunca se instala sola)', async () => {
    vi.mocked(getGtmClient).mockReturnValue(fakeClient() as never);

    const statuses = await getPlatformsStatus(ALIAS, 'ws1');
    const meta = statuses.find((s) => s.platform === 'meta');

    expect(meta).toMatchObject({ state: 'no-consent', needsConsent: true });
    expect(meta?.consent).toMatchObject({ granted: false });
  });

  it('con consentimiento pero sin plantilla instalada, queda en template-missing', async () => {
    await grantPlatformConsent({
      propertyAlias: ALIAS,
      platform: 'meta',
      galleryOwner: 'facebook',
      galleryRepository: 'GoogleTagManager-WebTemplate-For-FacebookPixel',
      consentedBy: 'persona@ejemplo.com',
    });
    vi.mocked(getGtmClient).mockReturnValue(fakeClient() as never);

    const statuses = await getPlatformsStatus(ALIAS, 'ws1');
    const meta = statuses.find((s) => s.platform === 'meta');

    expect(meta).toMatchObject({ state: 'template-missing' });
    expect(meta?.template).toMatchObject({ needed: true, detectable: true, installed: false });
  });

  it('si no se puede leer lo publicado, no dice que falta publicar', async () => {
    const client = fakeClient({
      listTags: vi.fn().mockResolvedValue([GA4_BASE]),
      getLiveVersion: vi.fn().mockRejectedValue(new Error('sin respuesta')),
    });
    vi.mocked(getGtmClient).mockReturnValue(client as never);
    const ga4 = (await getPlatformsStatus(ALIAS, 'ws1')).find((s) => s.platform === 'ga4');
    expect(ga4).toMatchObject({ state: 'publication-unknown', base: { tagId: '45', inLive: null } });
    expect(client.listTemplates).toHaveBeenCalledTimes(1);
  });

  it('detecta la base por tipo + prefijo del ID (aunque la renombren) y distingue publicada de sin publicar', async () => {
    const renamedBase = { ...GA4_BASE, name: 'Un nombre que le puso alguien' };
    const client = fakeClient({
      listTags: vi.fn().mockResolvedValue([renamedBase]),
      getLiveVersion: vi.fn().mockResolvedValue({ tag: [{ tagId: '45' }] }),
    });
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    const withLive = (await getPlatformsStatus(ALIAS, 'ws1')).find((s) => s.platform === 'ga4');
    expect(withLive).toMatchObject({ state: 'installed' });
    expect(withLive?.base).toMatchObject({ tagId: '45', inLive: true });

    const clientSinLive = fakeClient({ listTags: vi.fn().mockResolvedValue([GA4_BASE]) });
    vi.mocked(getGtmClient).mockReturnValue(clientSinLive as never);
    const sinLive = (await getPlatformsStatus(ALIAS, 'ws1')).find((s) => s.platform === 'ga4');
    expect(sinLive).toMatchObject({ state: 'installed-not-published' });
  });

  it('reconoce la base de Bing con cualquier nombre; una conversión suya no es la base', async () => {
    const uet = {
      tagId: '7',
      name: 'UET principal',
      type: 'baut',
      firingTriggerId: ['2147479553'],
      parameter: [
        { key: 'tagId', value: '900001' },
        { key: 'eventType', value: 'PAGE_LOAD' },
      ],
    };
    const bing = async (tag: object) => {
      vi.mocked(getGtmClient).mockReturnValue(fakeClient({ listTags: vi.fn().mockResolvedValue([tag]) }) as never);
      return (await getPlatformsStatus(ALIAS, 'ws1')).find((s) => s.platform === 'bing')?.base?.tagId;
    };
    expect(await bing(uet)).toBe('7');
    expect(await bing({ ...uet, firingTriggerId: ['8'] })).toBe('7');
    expect(
      await bing({
        ...uet,
        parameter: [
          uet.parameter[0]!,
          { key: 'eventType', value: 'CUSTOM' },
          { key: 'customEventAction', value: 'Registro' },
        ],
      })
    ).toBeNull();
  });

  it('sin base, queda en not-installed (aunque no necesite consentimiento)', async () => {
    vi.mocked(getGtmClient).mockReturnValue(fakeClient() as never);

    const ga4 = (await getPlatformsStatus(ALIAS, 'ws1')).find((s) => s.platform === 'ga4');

    expect(ga4).toMatchObject({ state: 'not-installed', needsConsent: false });
  });

  it('la base de galería con plantilla propia (TikTok) se detecta por type aunque la renombren', async () => {
    // En TikTok la base y los eventos usan plantillas distintas: el tipo identifica la base.
    await grantPlatformConsent({
      propertyAlias: ALIAS,
      platform: 'tiktok',
      galleryOwner: 'tiktok',
      galleryRepository: 'gtm-template-pixel',
      consentedBy: 'persona@ejemplo.com',
    });
    const client = fakeClient({
      listTemplates: vi.fn().mockResolvedValue([
        {
          templateId: '37',
          name: 'TikTok Pixel',
          galleryReference: { owner: 'tiktok', repository: 'gtm-template-pixel', galleryTemplateId: 'MRQN8' },
        },
        {
          templateId: '41',
          name: 'TikTok',
          galleryReference: { owner: 'luratic', repository: 'TikTok', galleryTemplateId: '5TN5N' },
        },
      ]),
      listTags: vi
        .fn()
        .mockResolvedValue([
          { tagId: '60', name: 'Base del pixel', type: 'cvt_5TN5N', parameter: [{ key: 'id', value: 'CFICTICIO' }] },
        ]),
    });
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    const tiktok = (await getPlatformsStatus(ALIAS, 'ws1')).find((s) => s.platform === 'tiktok');

    expect(tiktok).toMatchObject({ state: 'installed-not-published' });
    expect(tiktok?.base).toMatchObject({ tagId: '60', inLive: false });
    expect(tiktok?.template).toMatchObject({ installed: true, templateId: '41' });
  });
});
