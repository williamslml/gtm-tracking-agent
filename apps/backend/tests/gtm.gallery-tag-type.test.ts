/**
 * Resolución del `type` de un tag de plantilla de galería
 * (`src/gtm/gallery-tag-type.ts`).
 *
 * El hallazgo real que motiva esto (2026-09-18): el type de esos tags es
 * `cvt_<galleryTemplateId>` — verificado contra GTM real, donde la plantilla de
 * Meta del contenedor de prueba declara `galleryReference.galleryTemplateId =
 * "5RM3Q"` y los exports de producción tienen tags de tipo `cvt_5RM3Q`. El
 * modelo no puede conocer ese id, así que lo resuelve el backend contra la
 * plantilla oficial ya instalada (o la instala, con el consentimiento que dejó
 * el alta de la plataforma).
 *
 * Consentimiento REAL (base de datos) + GTM mockeado: lo que se prueba es el
 * gate y la resolución, que es donde no puede fallar abierto.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';

vi.mock('../src/gtm/client.js', async () => {
  const actual = await vi.importActual<typeof import('../src/gtm/client.js')>('../src/gtm/client.js');
  return { ...actual, getGtmClientForCredential: vi.fn(), getProperty: vi.fn() };
});

import { db } from '../src/db/client.js';
import { agentManagedEntities, platformConsents } from '../src/db/schema.js';
import { getGtmClientForCredential, getProperty } from '../src/gtm/client.js';
import { TIKTOK_BASE_GALLERY_SHA } from '../src/gtm/platform-catalog.js';
import { grantPlatformConsent } from '../src/gtm/platform-consents.js';
import {
  assertInstalledGalleryTagType,
  resolveGalleryTagType,
} from '../src/gtm/gallery-tag-type.js';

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

beforeEach(async () => {
  vi.clearAllMocks();
  vi.mocked(getProperty).mockResolvedValue(property as never);
  await db.delete(platformConsents).where(eq(platformConsents.propertyAlias, ALIAS));
  await db.delete(agentManagedEntities).where(eq(agentManagedEntities.propertyAlias, ALIAS));
});

describe('resolveGalleryTagType', () => {
  it('con la plantilla YA instalada la usa y no toca la galería', async () => {
    await grantPlatformConsent({
      propertyAlias: ALIAS,
      platform: 'meta',
      galleryOwner: 'facebook',
      galleryRepository: 'GoogleTagManager-WebTemplate-For-FacebookPixel',
      userId: 'user-1',
    });
    const client = fakeClient({ listTemplates: vi.fn().mockResolvedValue([META_INSTALLED]) });
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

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
      userId: 'user-1',
    });
    const client = fakeClient();
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    const type = await resolveGalleryTagType(ALIAS, 'ws1', 'meta');

    expect(client.importTemplateFromGallery).toHaveBeenCalledWith(property, 'ws1', {
      owner: 'facebook',
      repository: 'GoogleTagManager-WebTemplate-For-FacebookPixel',
    });
    expect(type).toBe('cvt_5RM3Q');

    // La instalación queda trazada como entidad gestionada (mismo criterio que
    // gtm_ensure_template_installed).
    const entities = await db
      .select()
      .from(agentManagedEntities)
      .where(eq(agentManagedEntities.propertyAlias, ALIAS));
    expect(entities).toHaveLength(1);
    expect(entities[0]).toMatchObject({ gtmEntityId: '36', entityType: 'template' });
  });

  it('sin consentimiento registrado falla cerrado y no llama a GTM', async () => {
    const client = fakeClient();
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    await expect(resolveGalleryTagType(ALIAS, 'ws1', 'meta')).rejects.toMatchObject({
      name: 'AppError',
      code: 'VALIDATION_ERROR',
    });
    expect(client.listTemplates).not.toHaveBeenCalled();
    expect(client.importTemplateFromGallery).not.toHaveBeenCalled();
  });

  it('usa las coordenadas del catálogo aunque el consentimiento no las tenga guardadas', async () => {
    // Las coordenadas viven en el catálogo (verificadas contra la galería real,
    // 2026-09-18) y el consentimiento es el gate de seguridad, no la fuente de
    // las coordenadas: por eso alcanza con que la integración esté registrada.
    await grantPlatformConsent({ propertyAlias: ALIAS, platform: 'clarity', userId: 'user-1' });
    const client = fakeClient({ listTemplates: vi.fn().mockResolvedValue([CLARITY_INSTALLED]) });
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    await expect(resolveGalleryTagType(ALIAS, 'ws1', 'clarity')).resolves.toBe('cvt_MQDKZ');
    expect(client.importTemplateFromGallery).not.toHaveBeenCalled();

    // En una plataforma con UNA sola plantilla, el id queda guardado en la
    // conexión: la próxima detección no depende de owner/repository.
    const [consent] = await db.select().from(platformConsents).where(eq(platformConsents.propertyAlias, ALIAS));
    expect(consent.galleryTemplateId).toBe('MQDKZ');
  });

  it('si GTM no devuelve galleryTemplateId falla cerrado en vez de inventar el type', async () => {
    await grantPlatformConsent({
      propertyAlias: ALIAS,
      platform: 'clarity',
      galleryOwner: 'microsoft',
      galleryRepository: 'clarity-gtm-template',
      userId: 'user-1',
    });
    const client = fakeClient({
      listTemplates: vi.fn().mockResolvedValue([]),
      importTemplateFromGallery: vi.fn().mockResolvedValue({
        templateId: '38',
        name: 'Microsoft Clarity - Official',
        galleryReference: { owner: 'microsoft', repository: 'clarity-gtm-template' },
      }),
    });
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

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
      userId: 'user-1',
    });
    const client = fakeClient();
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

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
      userId: 'user-1',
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
          galleryTemplateId: '5TN5N',
        },
      },
    ];
    const client = fakeClient({ listTemplates: vi.fn().mockResolvedValue(installed) });
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    await expect(resolveGalleryTagType(ALIAS, 'ws1', 'tiktok', undefined, 'event')).resolves.toBe('cvt_MRQN8');
    await expect(resolveGalleryTagType(ALIAS, 'ws1', 'tiktok', undefined, 'base')).resolves.toBe('cvt_5TN5N');

    // TikTok NO guarda el id en la conexión: hay dos plantillas por medio, así
    // que un único id apuntaría a la equivocada en el otro rol.
    const [consent] = await db.select().from(platformConsents).where(eq(platformConsents.propertyAlias, ALIAS));
    expect(consent.galleryTemplateId).toBeNull();
  });

  it('TikTok sin tagRole falla cerrado: no elige una de las dos plantillas por su cuenta', async () => {
    await grantPlatformConsent({
      propertyAlias: ALIAS,
      platform: 'tiktok',
      galleryOwner: 'tiktok',
      galleryRepository: 'gtm-template-pixel',
      userId: 'user-1',
    });
    const client = fakeClient();
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    await expect(resolveGalleryTagType(ALIAS, 'ws1', 'tiktok')).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    expect(client.listTemplates).not.toHaveBeenCalled();
  });

  it('TikTok instala la base de luratic con el sha fijado del catálogo', async () => {
    // El sha se fija para no tomar en silencio una revisión nueva de una
    // plantilla de tercero (ver SECURITY.md §24): mientras no esté fijado, se
    // instala la última, y el que devuelve GTM se escribe en el catálogo.
    await grantPlatformConsent({
      propertyAlias: ALIAS,
      platform: 'tiktok',
      galleryOwner: 'tiktok',
      galleryRepository: 'gtm-template-pixel',
      userId: 'user-1',
    });
    const client = fakeClient({
      listTemplates: vi.fn().mockResolvedValue([]),
      importTemplateFromGallery: vi.fn().mockResolvedValue({
        templateId: '41',
        name: 'TikTok',
        galleryReference: { owner: 'luratic', repository: 'TikTok', galleryTemplateId: '5TN5N' },
      }),
    });
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    await expect(resolveGalleryTagType(ALIAS, 'ws1', 'tiktok', undefined, 'base')).resolves.toBe('cvt_5TN5N');
    expect(client.importTemplateFromGallery).toHaveBeenCalledWith(property, 'ws1', {
      owner: 'luratic',
      repository: 'TikTok',
      sha: TIKTOK_BASE_GALLERY_SHA,
    });
  });

  it('la base de una plataforma que no es de galería no resuelve type de galería', async () => {
    await grantPlatformConsent({ propertyAlias: ALIAS, platform: 'bing', userId: 'user-1' });

    await expect(resolveGalleryTagType(ALIAS, 'ws1', 'bing', undefined, 'base')).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });
});

describe('assertInstalledGalleryTagType', () => {
  it('acepta un cvt_ que corresponde a una plantilla instalada', async () => {
    const client = fakeClient({ listTemplates: vi.fn().mockResolvedValue([META_INSTALLED, CLARITY_INSTALLED]) });
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    await expect(assertInstalledGalleryTagType(ALIAS, 'ws1', 'cvt_MQDKZ')).resolves.toBeUndefined();
  });

  it('rechaza un cvt_ inventado con un error que explica qué hacer', async () => {
    const client = fakeClient({ listTemplates: vi.fn().mockResolvedValue([META_INSTALLED]) });
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    await expect(assertInstalledGalleryTagType(ALIAS, 'ws1', 'cvt_ZZZZZ')).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });
});
