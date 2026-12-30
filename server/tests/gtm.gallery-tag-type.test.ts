/** Tipo real (`cvt_<id>`) de un tag de plantilla de galería. El consentimiento es el de verdad. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/gtm/client.js', async () => {
  const actual = await vi.importActual<typeof import('../src/gtm/client.js')>('../src/gtm/client.js');
  return { ...actual, getGtmClient: vi.fn(), getProperty: vi.fn() };
});

import { getGtmClient, getProperty } from '../src/gtm/client.js';
import { TIKTOK_BASE_GALLERY_SHA } from '../src/gtm/platform-catalog.js';
import { grantPlatformConsent } from '../src/gtm/platform-consents.js';
import { readState } from '../src/store/state.js';
import { assertInstalledGalleryTagType, resolveGalleryTagType } from '../src/gtm/gallery-tag-type.js';

const ALIAS = 'gallery-tag-type-test';
const property = { alias: ALIAS, accountId: 'acc1', containerId: 'cont1' } as never;

const META_INSTALLED = {
  templateId: '36',
  name: 'Meta Pixel',
  galleryReference: {
    owner: 'facebook',
    repository: 'GoogleTagManager-WebTemplate-For-FacebookPixel',
    version: 'd7103272dc194a9c1bdbeb1c484a1fac4a87fed5',
    galleryTemplateId: '5RM3Q',
  },
};

const CLARITY_INSTALLED = {
  templateId: '38',
  name: 'Microsoft Clarity - Official',
  galleryReference: {
    owner: 'microsoft',
    repository: 'clarity-gtm-template',
    version: 'a4013e',
    galleryTemplateId: 'MQDKZ',
  },
};

function fakeClient(overrides: Record<string, unknown> = {}) {
  return {
    listTemplates: vi.fn().mockResolvedValue([]),
    importTemplateFromGallery: vi.fn().mockResolvedValue(META_INSTALLED),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getProperty).mockResolvedValue(property as never);
});

describe('resolveGalleryTagType', () => {
  it('con la plantilla YA instalada la usa y no toca la galería', async () => {
    await grantPlatformConsent({
      propertyAlias: ALIAS,
      platform: 'meta',
      galleryOwner: 'facebook',
      galleryRepository: 'GoogleTagManager-WebTemplate-For-FacebookPixel',
      consentedBy: 'persona@ejemplo.com',
    });
    const client = fakeClient({ listTemplates: vi.fn().mockResolvedValue([META_INSTALLED]) });
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    const type = await resolveGalleryTagType(ALIAS, 'ws1', 'meta');

    expect(type).toBe('cvt_5RM3Q');
    expect(client.importTemplateFromGallery).not.toHaveBeenCalled();
  });

  it('si falta la plantilla la instala y usa el galleryTemplateId que devuelve GTM', async () => {
    await grantPlatformConsent({
      propertyAlias: ALIAS,
      platform: 'meta',
      galleryOwner: 'facebook',
      galleryRepository: 'GoogleTagManager-WebTemplate-For-FacebookPixel',
      consentedBy: 'persona@ejemplo.com',
    });
    const client = fakeClient();
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    const type = await resolveGalleryTagType(ALIAS, 'ws1', 'meta');

    expect(client.importTemplateFromGallery).toHaveBeenCalledWith(property, 'ws1', {
      owner: 'facebook',
      repository: 'GoogleTagManager-WebTemplate-For-FacebookPixel',
    });
    expect(type).toBe('cvt_5RM3Q');

    const entities = readState().managedEntities;
    expect(entities).toHaveLength(1);
    expect(entities[0]).toMatchObject({ gtmEntityId: '36', entityType: 'template' });
  });

  it('sin consentimiento registrado falla cerrado y no llama a GTM', async () => {
    const client = fakeClient();
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await expect(resolveGalleryTagType(ALIAS, 'ws1', 'meta')).rejects.toMatchObject({
      name: 'AppError',
      code: 'VALIDATION_ERROR',
    });
    expect(client.listTemplates).not.toHaveBeenCalled();
    expect(client.importTemplateFromGallery).not.toHaveBeenCalled();
  });

  it('usa las coordenadas del catálogo aunque el consentimiento no las tenga guardadas', async () => {
    // El consentimiento es la condición de seguridad; las coordenadas salen del catálogo.
    await grantPlatformConsent({ propertyAlias: ALIAS, platform: 'clarity', consentedBy: 'persona@ejemplo.com' });
    const client = fakeClient({ listTemplates: vi.fn().mockResolvedValue([CLARITY_INSTALLED]) });
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await expect(resolveGalleryTagType(ALIAS, 'ws1', 'clarity')).resolves.toBe('cvt_MQDKZ');
    expect(client.importTemplateFromGallery).not.toHaveBeenCalled();

    // En una plataforma con UNA sola plantilla, el id queda guardado en la
    // conexión: la próxima detección no depende de owner/repository.
    expect(readState().consents[0]?.galleryTemplateId).toBe('MQDKZ');
  });

  it('si GTM no devuelve galleryTemplateId falla cerrado en vez de inventar el type', async () => {
    await grantPlatformConsent({
      propertyAlias: ALIAS,
      platform: 'clarity',
      galleryOwner: 'microsoft',
      galleryRepository: 'clarity-gtm-template',
      consentedBy: 'persona@ejemplo.com',
    });
    const client = fakeClient({
      listTemplates: vi.fn().mockResolvedValue([]),
      importTemplateFromGallery: vi.fn().mockResolvedValue({
        templateId: '38',
        name: 'Microsoft Clarity - Official',
        galleryReference: { owner: 'microsoft', repository: 'clarity-gtm-template' },
      }),
    });
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await expect(resolveGalleryTagType(ALIAS, 'ws1', 'clarity')).rejects.toMatchObject({
      code: 'GTM_API_ERROR',
    });
  });

  it('una plataforma nativa no pasa por galería aunque la manden con el sentinel', async () => {
    await grantPlatformConsent({
      propertyAlias: ALIAS,
      platform: 'bing',
      galleryOwner: 'x',
      galleryRepository: 'y',
      consentedBy: 'persona@ejemplo.com',
    });
    const client = fakeClient();
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await expect(resolveGalleryTagType(ALIAS, 'ws1', 'bing')).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    expect(client.listTemplates).not.toHaveBeenCalled();
  });

  it('una plataforma desconocida falla con VALIDATION_ERROR', async () => {
    await expect(resolveGalleryTagType(ALIAS, 'ws1', 'no-existe')).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });

  it('TikTok: el rol decide la plantilla — evento con la oficial, base con la de luratic', async () => {
    await grantPlatformConsent({
      propertyAlias: ALIAS,
      platform: 'tiktok',
      galleryOwner: 'tiktok',
      galleryRepository: 'gtm-template-pixel',
      consentedBy: 'persona@ejemplo.com',
    });
    const installed = [
      {
        templateId: '37',
        name: 'TikTok Pixel',
        galleryReference: {
          owner: 'tiktok',
          repository: 'gtm-template-pixel',
          galleryTemplateId: 'MRQN8',
        },
      },
      {
        templateId: '41',
        name: 'TikTok',
        galleryReference: {
          owner: 'luratic',
          repository: 'TikTok',
          version: TIKTOK_BASE_GALLERY_SHA,
          galleryTemplateId: '5TN5N',
        },
      },
    ];
    const client = fakeClient({ listTemplates: vi.fn().mockResolvedValue(installed) });
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await expect(resolveGalleryTagType(ALIAS, 'ws1', 'tiktok', 'event')).resolves.toBe('cvt_MRQN8');
    await expect(resolveGalleryTagType(ALIAS, 'ws1', 'tiktok', 'base')).resolves.toBe('cvt_5TN5N');

    // TikTok NO guarda el id en la conexión: hay dos plantillas por medio, así
    // que un único id apuntaría a la equivocada en el otro rol.
    expect(readState().consents[0]?.galleryTemplateId).toBeNull();
  });

  it('TikTok sin tagRole falla cerrado: no elige una de las dos plantillas por su cuenta', async () => {
    await grantPlatformConsent({
      propertyAlias: ALIAS,
      platform: 'tiktok',
      galleryOwner: 'tiktok',
      galleryRepository: 'gtm-template-pixel',
      consentedBy: 'persona@ejemplo.com',
    });
    const client = fakeClient();
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await expect(resolveGalleryTagType(ALIAS, 'ws1', 'tiktok')).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    expect(client.listTemplates).not.toHaveBeenCalled();
  });

  it('TikTok instala la base de luratic con el sha fijado del catálogo', async () => {
    // Revisión fija: una plantilla de un tercero no cambia sola.
    await grantPlatformConsent({
      propertyAlias: ALIAS,
      platform: 'tiktok',
      galleryOwner: 'tiktok',
      galleryRepository: 'gtm-template-pixel',
      consentedBy: 'persona@ejemplo.com',
    });
    const client = fakeClient({
      listTemplates: vi.fn().mockResolvedValue([]),
      importTemplateFromGallery: vi.fn().mockResolvedValue({
        templateId: '41',
        name: 'TikTok',
        galleryReference: {
          owner: 'luratic',
          repository: 'TikTok',
          version: TIKTOK_BASE_GALLERY_SHA,
          galleryTemplateId: '5TN5N',
        },
      }),
    });
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await expect(resolveGalleryTagType(ALIAS, 'ws1', 'tiktok', 'base')).resolves.toBe('cvt_5TN5N');
    expect(client.importTemplateFromGallery).toHaveBeenCalledWith(property, 'ws1', {
      owner: 'luratic',
      repository: 'TikTok',
      sha: TIKTOK_BASE_GALLERY_SHA,
    });
  });

  it('la base de una plataforma que no es de galería no resuelve type de galería', async () => {
    await grantPlatformConsent({ propertyAlias: ALIAS, platform: 'bing', consentedBy: 'persona@ejemplo.com' });

    await expect(resolveGalleryTagType(ALIAS, 'ws1', 'bing', 'base')).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });
});

describe('assertInstalledGalleryTagType', () => {
  it('acepta un cvt_ que corresponde a una plantilla instalada', async () => {
    const client = fakeClient({ listTemplates: vi.fn().mockResolvedValue([META_INSTALLED, CLARITY_INSTALLED]) });
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await expect(assertInstalledGalleryTagType(ALIAS, 'ws1', 'cvt_MQDKZ')).resolves.toBeUndefined();
  });

  it('rechaza un cvt_ inventado con un error que explica qué hacer', async () => {
    const client = fakeClient({ listTemplates: vi.fn().mockResolvedValue([META_INSTALLED]) });
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await expect(assertInstalledGalleryTagType(ALIAS, 'ws1', 'cvt_ZZZZZ')).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });
});
