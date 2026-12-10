/**
 * gtm_get_platform_status — estado por plataforma (solo lectura).
 *
 * Detección en 3 niveles: consentimiento → plantilla de la galería → etiqueta
 * base (workspace + versión publicada). GTM mockeado; el consentimiento es
 * real (base de datos), porque es parte del estado que se reporta.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';

vi.mock('../src/gtm/client.js', async () => {
  const actual = await vi.importActual<typeof import('../src/gtm/client.js')>('../src/gtm/client.js');
  return { ...actual, getGtmClientForCredential: vi.fn(), getProperty: vi.fn() };
});

import { db } from '../src/db/client.js';
import { platformConsents } from '../src/db/schema.js';
import { getGtmClientForCredential, getProperty } from '../src/gtm/client.js';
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
    listTemplates: vi.fn().mockResolvedValue([]),
    getLiveVersion: vi.fn().mockResolvedValue(null),
    ...overrides,
  };
}

beforeEach(async () => {
  vi.clearAllMocks();
  vi.mocked(getProperty).mockResolvedValue(property as never);
  await db.delete(platformConsents).where(eq(platformConsents.propertyAlias, ALIAS));
});

describe('getPlatformsStatus', () => {
  it('reporta las 10 plataformas del catálogo', async () => {
    vi.mocked(getGtmClientForCredential).mockReturnValue(fakeClient() as never);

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
    vi.mocked(getGtmClientForCredential).mockReturnValue(fakeClient() as never);

    const statuses = await getPlatformsStatus(ALIAS, 'ws1');
    const meta = statuses.find((s) => s.platform === 'meta');

    expect(meta).toMatchObject({ state: 'no-consent', needsConsent: true });
    expect(meta?.consent).toMatchObject({ granted: false });
  });

  it('con consentimiento pero sin plantilla instalada, queda en template-missing', async () => {
    await grantPlatformConsent({
      propertyAlias: ALIAS,
      platform: 'meta',
      galleryOwner: 'facebookincubator',
      galleryRepository: 'facebook-pixel',
      userId: 'user-1',
    });
    vi.mocked(getGtmClientForCredential).mockReturnValue(fakeClient() as never);

    const statuses = await getPlatformsStatus(ALIAS, 'ws1');
    const meta = statuses.find((s) => s.platform === 'meta');

    expect(meta).toMatchObject({ state: 'template-missing' });
    expect(meta?.template).toMatchObject({ needed: true, detectable: true, installed: false });
  });

  it('detecta la base por tipo + prefijo del ID (aunque la renombren) y distingue publicada de sin publicar', async () => {
    const renamedBase = { ...GA4_BASE, name: 'Un nombre que le puso alguien' };
    const client = fakeClient({
      listTags: vi.fn().mockResolvedValue([renamedBase]),
      getLiveVersion: vi.fn().mockResolvedValue({ tag: [{ tagId: '45' }] }),
    });
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    const withLive = (await getPlatformsStatus(ALIAS, 'ws1')).find((s) => s.platform === 'ga4');
    expect(withLive).toMatchObject({ state: 'installed' });
    expect(withLive?.base).toMatchObject({ tagId: '45', inLive: true });

    const clientSinLive = fakeClient({ listTags: vi.fn().mockResolvedValue([GA4_BASE]) });
    vi.mocked(getGtmClientForCredential).mockReturnValue(clientSinLive as never);
    const sinLive = (await getPlatformsStatus(ALIAS, 'ws1')).find((s) => s.platform === 'ga4');
    expect(sinLive).toMatchObject({ state: 'installed-not-published' });
  });

  it('sin base, queda en not-installed (aunque no necesite consentimiento)', async () => {
    vi.mocked(getGtmClientForCredential).mockReturnValue(fakeClient() as never);

    const ga4 = (await getPlatformsStatus(ALIAS, 'ws1')).find((s) => s.platform === 'ga4');

    expect(ga4).toMatchObject({ state: 'not-installed', needsConsent: false });
  });

  it('la base de galería con plantilla propia (TikTok) se detecta por type aunque la renombren', async () => {
    // TikTok es el único caso en que la base y los eventos usan plantillas
    // distintas: la base es la de luratic (`cvt_5TN5N`) y los eventos la oficial
    // (`cvt_MRQN8`). Por eso el type identifica la base sin ambigüedad, aunque
    // alguien le cambie el nombre a mano.
    await grantPlatformConsent({
      propertyAlias: ALIAS,
      platform: 'tiktok',
      galleryOwner: 'tiktok',
      galleryRepository: 'gtm-template-pixel',
      userId: 'user-1',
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
      listTags: vi.fn().mockResolvedValue([
        { tagId: '60', name: 'Base del pixel', type: 'cvt_5TN5N', parameter: [{ key: 'id', value: 'CFICTICIO' }] },
      ]),
    });
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    const tiktok = (await getPlatformsStatus(ALIAS, 'ws1')).find((s) => s.platform === 'tiktok');

    expect(tiktok).toMatchObject({ state: 'installed-not-published' });
    expect(tiktok?.base).toMatchObject({ tagId: '60', inLive: false });
    expect(tiktok?.template).toMatchObject({ installed: true, templateId: '41' });
  });
});
