/**
 * gtm_ensure_template_installed — instala la plantilla oficial de una
 * plataforma de galería, con consentimiento registrado como gate.
 *
 * Consentimiento REAL (base de datos) + GTM mockeado: lo que se prueba es el
 * gate de seguridad, que es lo que no puede fallar abierto.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';

vi.mock('../src/gtm/client.js', async () => {
  const actual = await vi.importActual<typeof import('../src/gtm/client.js')>('../src/gtm/client.js');
  return { ...actual, getGtmClientForCredential: vi.fn(), getProperty: vi.fn() };
});

import { db } from '../src/db/client.js';
import { agentManagedEntities, platformConsents } from '../src/db/schema.js';
import { getGtmClientForCredential, getProperty } from '../src/gtm/client.js';
import { getActivePlatformConsent, grantPlatformConsent, revokePlatformConsent } from '../src/gtm/platform-consents.js';
import { gtm_ensure_template_installed } from '../src/mcp/tools/gtm.tools.js';

const ALIAS = 'ensure-template-test';
const property = { alias: ALIAS, accountId: 'acc1', containerId: 'cont1' } as never;

const META_TEMPLATE = {
  templateId: '5',
  name: 'Facebook Pixel',
  galleryReference: { owner: 'facebookincubator', repository: 'facebook-pixel', version: 'abc123' },
};

function fakeClient(overrides: Record<string, unknown> = {}) {
  return {
    listTemplates: vi.fn().mockResolvedValue([]),
    importTemplateFromGallery: vi.fn().mockResolvedValue(META_TEMPLATE),
    listFolders: vi.fn().mockResolvedValue([]),
    createFolder: vi.fn().mockResolvedValue({ folderId: 'f1', name: 'GTM Tracking Agent' }),
    moveEntityToFolder: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

beforeEach(async () => {
  vi.clearAllMocks();
  vi.mocked(getProperty).mockResolvedValue(property as never);
  await db.delete(platformConsents).where(eq(platformConsents.propertyAlias, ALIAS));
  await db.delete(agentManagedEntities).where(eq(agentManagedEntities.propertyAlias, ALIAS));
});

describe('gtm_ensure_template_installed', () => {
  it('sin consentimiento NO instala nada: falla cerrado ante la galería', async () => {
    const client = fakeClient();
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    await expect(
      gtm_ensure_template_installed(ALIAS, 'ws1', 'meta', 'facebookincubator', 'facebook-pixel')
    ).rejects.toMatchObject({ name: 'AppError', code: 'VALIDATION_ERROR' });
    expect(client.importTemplateFromGallery).not.toHaveBeenCalled();
  });

  it('con consentimiento (y revocado de nuevo) vuelve a fallar cerrado', async () => {
    await grantPlatformConsent({ propertyAlias: ALIAS, platform: 'meta', userId: 'user-1' });
    await revokePlatformConsent((await getActivePlatformConsent(ALIAS, 'meta'))!.id);
    const client = fakeClient();
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    await expect(
      gtm_ensure_template_installed(ALIAS, 'ws1', 'meta', 'facebookincubator', 'facebook-pixel')
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(client.importTemplateFromGallery).not.toHaveBeenCalled();
  });

  it('con consentimiento: instala la plantilla, la registra como entidad "template" y devuelve el sha', async () => {
    await grantPlatformConsent({ propertyAlias: ALIAS, platform: 'meta', platformId: 'pixel-demo', userId: 'user-1' });
    const client = fakeClient();
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    const result = await gtm_ensure_template_installed(
      ALIAS,
      'ws1',
      'meta',
      'facebookincubator',
      'facebook-pixel'
    );

    expect(client.importTemplateFromGallery).toHaveBeenCalledWith(property, 'ws1', {
      owner: 'facebookincubator',
      repository: 'facebook-pixel',
    });
    expect(result).toMatchObject({ installed: true, alreadyExisted: false });
    expect(result.template.gallerySha).toBe('abc123');

    const entities = await db
      .select()
      .from(agentManagedEntities)
      .where(eq(agentManagedEntities.propertyAlias, ALIAS));
    expect(entities).toHaveLength(1);
    expect(entities[0]).toMatchObject({ gtmEntityId: '5', entityType: 'template' });
  });

  it('si la plantilla ya está instalada, no toca la galería (idempotente)', async () => {
    await grantPlatformConsent({ propertyAlias: ALIAS, platform: 'meta', userId: 'user-1' });
    const client = fakeClient({ listTemplates: vi.fn().mockResolvedValue([META_TEMPLATE]) });
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    const result = await gtm_ensure_template_installed(ALIAS, 'ws1', 'meta', 'facebookincubator', 'facebook-pixel');

    expect(result).toMatchObject({ alreadyExisted: true });
    expect(client.importTemplateFromGallery).not.toHaveBeenCalled();
  });
});
