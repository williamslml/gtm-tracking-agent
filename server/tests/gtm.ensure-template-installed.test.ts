/** Instalar una plantilla: solo las del catálogo, con su revisión fija y con el consentimiento de la persona. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/stape/gateway.js', async () => (await import('./helpers/fake-gtm.js')).gatewayMock());

import { assertInstalledGalleryTagType, resolveGalleryTagType } from '../src/gtm/gallery-tag-type.js';
import { TIKTOK_BASE_GALLERY_SHA } from '../src/gtm/platform-catalog.js';
import { getActivePlatformConsent, grantPlatformConsent, revokePlatformConsent } from '../src/gtm/platform-consents.js';
import { gtm_ensure_template_installed, gtm_list_templates } from '../src/mcp/tools/gtm.tools.js';
import { readState } from '../src/store/state.js';
import { fakeGtm, galleryTemplateIdFor, registerTestProperty, type FakeContainer } from './helpers/fake-gtm.js';

const ALIAS = 'sitio';
const META = ['facebook', 'GoogleTagManager-WebTemplate-For-FacebookPixel'] as const;
const IMPORT = 'gtm_template_write.importFromGallery';

let container: FakeContainer;
let ws: string;
const consent = (platform: string, propertyAlias = ALIAS) =>
  grantPlatformConsent({ propertyAlias, platform, consentedBy: 'persona@ejemplo.com' });

beforeEach(async () => {
  fakeGtm.reset();
  container = await registerTestProperty(ALIAS);
  ws = container.workspace().workspaceId;
});

describe('gtm_ensure_template_installed', () => {
  it('sin consentimiento no instala nada', async () => {
    await expect(gtm_ensure_template_installed(ALIAS, ws, 'meta', ...META)).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    expect(fakeGtm.calls).toEqual([]);
  });

  it('con el consentimiento revocado vuelve a fallar', async () => {
    await consent('meta');
    await revokePlatformConsent((await getActivePlatformConsent(ALIAS, 'meta'))!.id);
    await expect(gtm_ensure_template_installed(ALIAS, ws, 'meta', ...META)).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    expect(fakeGtm.calls).toEqual([]);
  });

  it('el consentimiento de otra propiedad o de otra plataforma no sirve', async () => {
    await registerTestProperty('otra');
    await consent('meta', 'otra');
    await consent('clarity');
    await expect(gtm_ensure_template_installed(ALIAS, ws, 'meta')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(fakeGtm.calls).toEqual([]);
  });

  it('con consentimiento la instala, la registra como gestionada y guarda su ID en la conexión', async () => {
    await consent('meta');
    const result = await gtm_ensure_template_installed(ALIAS, ws, 'meta', ...META);

    expect(result).toMatchObject({ installed: true, alreadyExisted: false });
    expect(fakeGtm.callsTo(IMPORT)).toEqual([
      expect.objectContaining({ galleryOwner: META[0], galleryRepository: META[1], acknowledgePermissions: true }),
    ]);
    expect(container.workspace().customTemplate).toHaveLength(1);
    expect(readState().managedEntities).toMatchObject([
      { propertyAlias: ALIAS, gtmEntityId: result.template.templateId, entityType: 'template' },
    ]);
    expect((await getActivePlatformConsent(ALIAS, 'meta'))?.galleryTemplateId).toBe(galleryTemplateIdFor(...META));
  });

  it('sin coordenadas usa las del catálogo', async () => {
    await consent('meta');
    await gtm_ensure_template_installed(ALIAS, ws, 'meta');
    expect(fakeGtm.callsTo(IMPORT)[0]).toMatchObject({ galleryOwner: META[0], galleryRepository: META[1] });
  });

  it('si ya está instalada no la importa ni la cuenta como creada por el agente', async () => {
    await consent('meta');
    container.addGalleryTemplate({ owner: META[0], repository: META[1] });
    expect(await gtm_ensure_template_installed(ALIAS, ws, 'meta')).toMatchObject({ alreadyExisted: true });
    expect(fakeGtm.writes()).toEqual([]);
    expect(readState().managedEntities).toEqual([]);
  });

  it('repetirla no duplica la plantilla', async () => {
    await consent('meta');
    await gtm_ensure_template_installed(ALIAS, ws, 'meta');
    await gtm_ensure_template_installed(ALIAS, ws, 'meta');
    expect(fakeGtm.callsTo(IMPORT)).toHaveLength(1);
    expect(await gtm_list_templates(ALIAS, ws)).toHaveLength(1);
  });

  it('una plantilla fuera del catálogo se rechaza aunque haya consentimiento', async () => {
    await consent('meta');
    await expect(gtm_ensure_template_installed(ALIAS, ws, 'meta', 'desconocido', 'plantilla')).rejects.toThrow(
      /solo se instalan/
    );
    await expect(gtm_ensure_template_installed(ALIAS, ws, 'meta', 'luratic', 'TikTok')).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    expect(fakeGtm.writes()).toEqual([]);
  });

  it('el consentimiento guardado con otra plantilla tampoco la habilita', async () => {
    await grantPlatformConsent({
      propertyAlias: ALIAS,
      platform: 'meta',
      galleryOwner: 'desconocido',
      galleryRepository: 'plantilla',
      consentedBy: 'persona@ejemplo.com',
    });
    await expect(gtm_ensure_template_installed(ALIAS, ws, 'meta')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(fakeGtm.writes()).toEqual([]);
  });

  it('una plataforma con tag propio de GTM no usa la galería', async () => {
    await consent('ga4');
    await expect(gtm_ensure_template_installed(ALIAS, ws, 'ga4')).rejects.toThrow(/no usa una plantilla/);
    expect(fakeGtm.writes()).toEqual([]);
  });

  it('la base de TikTok usa siempre su revisión fija y no guarda un ID único en la conexión', async () => {
    await consent('tiktok');
    expect(TIKTOK_BASE_GALLERY_SHA).toMatch(/^[0-9a-f]{40}$/);
    await gtm_ensure_template_installed(ALIAS, ws, 'tiktok', 'luratic', 'TikTok');
    expect(fakeGtm.callsTo(IMPORT)[0]).toMatchObject({ galleryOwner: 'luratic', gallerySha: TIKTOK_BASE_GALLERY_SHA });
    expect((await getActivePlatformConsent(ALIAS, 'tiktok'))?.galleryTemplateId).toBeNull();
  });

  it('no usa una plantilla con revisión fija que ya está instalada con otra, ni por su tipo directo', async () => {
    await consent('tiktok');
    container.addGalleryTemplate({ owner: 'luratic', repository: 'TikTok', sha: 'f'.repeat(40) });
    await expect(gtm_ensure_template_installed(ALIAS, ws, 'tiktok', 'luratic', 'TikTok')).rejects.toThrow(
      /otra revisión/
    );
    await expect(resolveGalleryTagType(ALIAS, ws, 'tiktok', 'base')).rejects.toThrow(/otra revisión/);
    await expect(
      assertInstalledGalleryTagType(ALIAS, ws, `cvt_${galleryTemplateIdFor('luratic', 'TikTok')}`)
    ).rejects.toThrow(/otra revisión/);
    expect(fakeGtm.writes()).toEqual([]);
  });

  it('usa la que ya está instalada con la revisión fija', async () => {
    await consent('tiktok');
    container.addGalleryTemplate({ owner: 'luratic', repository: 'TikTok', sha: TIKTOK_BASE_GALLERY_SHA });
    expect(await gtm_ensure_template_installed(ALIAS, ws, 'tiktok', 'luratic', 'TikTok')).toMatchObject({
      alreadyExisted: true,
    });
    await expect(
      assertInstalledGalleryTagType(ALIAS, ws, `cvt_${galleryTemplateIdFor('luratic', 'TikTok')}`)
    ).resolves.toBeUndefined();
  });
});
