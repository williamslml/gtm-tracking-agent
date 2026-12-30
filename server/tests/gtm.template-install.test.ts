/** Plantillas de la galería: detección por `galleryReference` e instalación idempotente. */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/gtm/client.js', async () => {
  const actual = await vi.importActual<typeof import('../src/gtm/client.js')>('../src/gtm/client.js');
  return { ...actual, getGtmClient: vi.fn(), getProperty: vi.fn() };
});

import { getGtmClient, getProperty } from '../src/gtm/client.js';
import {
  detectTemplate,
  findInstalledTemplate,
  installGalleryTemplate,
  toContainerTemplateInfo,
} from '../src/gtm/template-install.js';

const property = { alias: 'demo', accountId: 'acc1', containerId: 'cont1' } as never;
const META_REF = { owner: 'facebookincubator', repository: 'facebook-pixel' };

const META_TEMPLATE = {
  templateId: '5',
  name: 'Facebook Pixel',
  galleryReference: {
    owner: 'facebookincubator',
    repository: 'facebook-pixel',
    version: 'abc123',
    host: 'tagmanager.google.com',
  },
};

function fakeClient(overrides: Record<string, unknown> = {}) {
  return {
    listTemplates: vi.fn().mockResolvedValue([]),
    importTemplateFromGallery: vi.fn().mockResolvedValue(META_TEMPLATE),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getProperty).mockResolvedValue(property as never);
});

describe('toContainerTemplateInfo / findInstalledTemplate', () => {
  it('mapea la referencia de galería (owner, repository, sha, host)', () => {
    expect(toContainerTemplateInfo(META_TEMPLATE)).toEqual({
      templateId: '5',
      name: 'Facebook Pixel',
      galleryOwner: 'facebookincubator',
      galleryRepository: 'facebook-pixel',
      gallerySha: 'abc123',
      modified: false,
      galleryHost: 'tagmanager.google.com',
      // El id EN LA GALERÍA es el que define el type del tag (`cvt_<id>`) —
      // no confundir con `templateId`, que es el id dentro del contenedor.
      galleryTemplateId: null,
    });
  });

  it('encuentra la plantilla por owner+repository, sin importar mayúsculas ni el nombre visible', () => {
    const installed = [toContainerTemplateInfo({ ...META_TEMPLATE, name: 'Un nombre que le puso alguien' })];
    expect(
      findInstalledTemplate(installed, { owner: 'FacebookIncubator', repository: 'FACEBOOK-PIXEL' })
    ).toMatchObject({ templateId: '5' });
  });

  it('no confunde una plantilla de otra plataforma', () => {
    const installed = [toContainerTemplateInfo(META_TEMPLATE)];
    expect(findInstalledTemplate(installed, { owner: 'tiktok', repository: 'tiktok-pixel' })).toBeNull();
  });
});

describe('detectTemplate', () => {
  it('devuelve la plantilla instalada o null, leyendo el workspace', async () => {
    const client = fakeClient({ listTemplates: vi.fn().mockResolvedValue([META_TEMPLATE]) });
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    expect(await detectTemplate('demo', 'ws1', META_REF)).toMatchObject({ templateId: '5', gallerySha: 'abc123' });
    expect(await detectTemplate('demo', 'ws1', { owner: 'tiktok', repository: 'tiktok-pixel' })).toBeNull();
  });
});

describe('installGalleryTemplate', () => {
  it('no toca la galería si la plantilla ya está instalada (idempotente)', async () => {
    const client = fakeClient({ listTemplates: vi.fn().mockResolvedValue([META_TEMPLATE]) });
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    const result = await installGalleryTemplate('demo', 'ws1', META_REF);

    expect(result).toMatchObject({ installed: true, alreadyExisted: true });
    expect(client.importTemplateFromGallery).not.toHaveBeenCalled();
  });

  it('instala la plantilla si falta y devuelve el sha que quedó registrado', async () => {
    const client = fakeClient();
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    const result = await installGalleryTemplate('demo', 'ws1', META_REF);

    expect(client.importTemplateFromGallery).toHaveBeenCalledWith(property, 'ws1', {
      owner: 'facebookincubator',
      repository: 'facebook-pixel',
    });
    expect(result).toMatchObject({ installed: true, alreadyExisted: false });
    expect(result.template.gallerySha).toBe('abc123');
  });

  it('pasa el sha cuando se fija una revisión exacta', async () => {
    // GTM informa en `version` la revisión que instaló.
    const installed = {
      ...META_TEMPLATE,
      galleryReference: { ...META_TEMPLATE.galleryReference, version: 'sha-fijo' },
    };
    const client = fakeClient({ importTemplateFromGallery: vi.fn().mockResolvedValue(installed) });
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await expect(installGalleryTemplate('demo', 'ws1', { ...META_REF, sha: 'sha-fijo' })).resolves.toMatchObject({
      installed: true,
      template: { gallerySha: 'sha-fijo' },
    });

    expect(client.importTemplateFromGallery).toHaveBeenCalledWith(
      property,
      'ws1',
      expect.objectContaining({ sha: 'sha-fijo' })
    );
  });

  it.each([
    ['otra revisión', {}, 'sha-fijo'],
    ['sin revisión informada', { version: undefined }, 'sha-fijo'],
    ['la misma revisión, pero modificada', { isModified: true }, 'abc123'],
  ])('con un sha fijo no usa la instalada con %s', async (_name, change, sha) => {
    const installed = { ...META_TEMPLATE, galleryReference: { ...META_TEMPLATE.galleryReference, ...change } };
    const client = fakeClient({ listTemplates: vi.fn().mockResolvedValue([installed]) });
    vi.mocked(getGtmClient).mockReturnValue(client as never);
    await expect(installGalleryTemplate('demo', 'ws1', { ...META_REF, sha })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    expect(client.importTemplateFromGallery).not.toHaveBeenCalled();
  });

  it.each([
    ['otra revisión', { version: 'otra' }],
    ['ninguna revisión', { version: undefined }],
    ['la pedida, pero modificada', { version: 'sha-fijo', isModified: true }],
  ])('con un sha fijo no da por instalada la plantilla si GTM informa %s', async (_name, change) => {
    const received = { ...META_TEMPLATE, galleryReference: { ...META_TEMPLATE.galleryReference, ...change } };
    const client = fakeClient({ importTemplateFromGallery: vi.fn().mockResolvedValue(received) });
    vi.mocked(getGtmClient).mockReturnValue(client as never);
    await expect(installGalleryTemplate('demo', 'ws1', { ...META_REF, sha: 'sha-fijo' })).rejects.toThrow(
      /no se usó.*puede borrarla/
    );
  });

  it('falla cerrado sin owner/repository (nunca adivina una plantilla de la galería)', async () => {
    const client = fakeClient();
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await expect(installGalleryTemplate('demo', 'ws1', { owner: '', repository: 'x' })).rejects.toMatchObject({
      name: 'AppError',
      code: 'VALIDATION_ERROR',
    });
    expect(client.importTemplateFromGallery).not.toHaveBeenCalled();
  });

  it('falla cerrado (GTM_API_ERROR) si GTM no devuelve templateId', async () => {
    const client = fakeClient({ importTemplateFromGallery: vi.fn().mockResolvedValue({ name: 'sin id' }) });
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await expect(installGalleryTemplate('demo', 'ws1', META_REF)).rejects.toMatchObject({
      name: 'AppError',
      code: 'GTM_API_ERROR',
    });
  });
});
