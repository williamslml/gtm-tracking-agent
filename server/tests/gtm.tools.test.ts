/** Crear, editar, borrar y adoptar entidades, y crear versiones: barreras que no dependen del modelo. */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/gtm/client.js', async () => {
  const actual = await vi.importActual<typeof import('../src/gtm/client.js')>('../src/gtm/client.js');
  return { ...actual, getGtmClient: vi.fn(), getProperty: vi.fn() };
});

import { getGtmClient, getProperty, setActiveWorkspace } from '../src/gtm/client.js';
import { grantPlatformConsent } from '../src/gtm/platform-consents.js';
import { registerPendingItem } from '../src/gtm/pending-items.js';
import { isManagedEntity, recordAgentEntity } from '../src/gtm/attribution.js';
import { propertyState, readState } from '../src/store/state.js';
import {
  gtm_create_tag,
  gtm_update_tag,
  gtm_delete_tag,
  gtm_delete_trigger,
  gtm_delete_variable,
  gtm_adopt_entity,
  gtm_create_version,
  gtm_get_or_create_active_workspace,
} from '../src/mcp/tools/gtm.tools.js';

const property = {
  alias: 'demo',
  accountId: 'acc1',
  containerId: 'cont1',
  activeWorkspaceId: 'ws1',
};

const SAFE_HTML = {
  type: 'html',
  parameter: [{ type: 'template', key: 'html', value: '<script>console.log("ok")</script>' }],
};
const REPEATED_HTML = {
  type: 'html',
  parameter: [
    { type: 'template', key: 'html', value: '<script>console.log("ok")</script>' },
    { type: 'template', key: 'html', value: '<script>eval("x")</script>' },
  ],
};
const DANGEROUS_HTML = {
  type: 'html',
  parameter: [{ type: 'template', key: 'html', value: '<script>eval("x")</script>' }],
};

function fakeClient(overrides: Record<string, unknown> = {}) {
  return {
    createTag: vi.fn().mockResolvedValue({ tagId: 't1', name: '[Agent] tag' }),
    updateTag: vi.fn().mockResolvedValue({ tagId: 't1', name: '[Agent] tag' }),
    getTag: vi.fn().mockResolvedValue({ tagId: 't1', type: 'gaawe', parameter: [] }),
    getTrigger: vi.fn().mockResolvedValue({ triggerId: 'trg-1', type: 'CLICK' }),
    getVariable: vi.fn().mockResolvedValue({ variableId: 'var-1', type: 'c' }),
    updateTrigger: vi.fn().mockResolvedValue({ triggerId: 'trg-1', name: '[Agent] trigger' }),
    createVersion: vi.fn().mockResolvedValue({ containerVersion: { containerVersionId: 'v1' } }),
    syncWorkspace: vi.fn().mockResolvedValue({ mergeConflict: [] }),
    // GTM BORRA la workspace al crear la version y deja una default nueva:
    listWorkspaces: vi.fn().mockResolvedValue([{ workspaceId: 'ws-rotada', name: 'Default Workspace' }]),
    getOrCreateDefaultWorkspace: vi.fn().mockResolvedValue('ws-rotada'),
    deleteTag: vi.fn().mockResolvedValue(undefined),
    deleteTrigger: vi.fn().mockResolvedValue(undefined),
    deleteVariable: vi.fn().mockResolvedValue(undefined),
    listTags: vi.fn().mockResolvedValue([]),
    listTriggers: vi.fn().mockResolvedValue([]),
    listVariables: vi.fn().mockResolvedValue([]),
    listBuiltInVariables: vi.fn().mockResolvedValue([]),
    listTemplates: vi.fn().mockResolvedValue([]),
    getLiveVersion: vi.fn().mockResolvedValue(null),
    importTemplateFromGallery: vi.fn().mockResolvedValue({
      templateId: '99',
      name: 'Plantilla importada',
      galleryReference: { owner: 'luratic', repository: 'TikTok', galleryTemplateId: '5TN5N' },
    }),
    listFolders: vi.fn().mockResolvedValue([{ folderId: 'folder-1', name: 'GTM Tracking Agent' }]),
    createFolder: vi.fn().mockResolvedValue({ folderId: 'folder-1', name: 'GTM Tracking Agent' }),
    moveEntityToFolder: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getProperty).mockResolvedValue(property as never);
});

describe('gtm_create_tag — validación de Custom HTML', () => {
  it('crea un tag html normalmente cuando el HTML pasa el validador', async () => {
    const client = fakeClient();
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await gtm_create_tag('demo', 'ws1', { name: 'ok', ...SAFE_HTML });

    expect(client.createTag).toHaveBeenCalled();
  });

  it.each([REPEATED_HTML, { ...DANGEROUS_HTML, parameter: [{ ...DANGEROUS_HTML.parameter[0]!, key: 'HTML' }] }])(
    'el código repetido o con otra clave no se cuela sin revisar',
    async (tag) => {
      const client = fakeClient();
      vi.mocked(getGtmClient).mockReturnValue(client as never);
      await expect(gtm_create_tag('demo', 'ws1', { name: 'doble', ...tag })).rejects.toThrow(/una sola vez/);
      expect(client.createTag).not.toHaveBeenCalled();
    }
  );

  it('rechaza crear un tag html con un patrón peligroso, sin llamar a client.createTag', async () => {
    const client = fakeClient();
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await expect(gtm_create_tag('demo', 'ws1', { name: 'malo', ...DANGEROUS_HTML })).rejects.toMatchObject({
      name: 'AppError',
      code: 'VALIDATION_ERROR',
    });
    expect(client.createTag).not.toHaveBeenCalled();
  });

  it('no valida nada para un tag que no es de tipo html (ej. gaawe)', async () => {
    const client = fakeClient();
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await gtm_create_tag('demo', 'ws1', { name: 'ga4', type: 'gaawe' });

    expect(client.createTag).toHaveBeenCalled();
  });
});

describe('gtm_create_tag / gtm_update_tag — datos personales como valor fijo', () => {
  const code =
    "<script>window.tracker.registerEvent({ name: 'alta', parameters: [{ key: 'email', source: 'fixed', value: 'ana@example.com' }] });</script>";
  const sdkEvent = { type: 'html', parameter: [{ type: 'template', key: 'html', value: code }] };
  const ga4 = { type: 'gaawe', parameter: [{ type: 'template', key: 'email', value: 'ana@example.com' }] };

  it.each([sdkEvent, ga4])('rechaza crearlo, sin repetir el dato: $type', async (config) => {
    const client = fakeClient();
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    const failure = await gtm_create_tag('demo', 'ws1', { name: 'alta', ...config }).catch((error: Error) => error);

    expect(failure).toMatchObject({ code: 'VALIDATION_ERROR', message: expect.stringContaining('email') });
    expect((failure as Error).message).not.toContain('ana@example.com');
    expect(client.createTag).not.toHaveBeenCalled();
  });

  it('rechaza editar un tag para ponerlo', async () => {
    const client = fakeClient();
    vi.mocked(getGtmClient).mockReturnValue(client as never);
    await recordAgentEntity('demo', 'tag', 't1');

    await expect(gtm_update_tag('demo', 'ws1', 't1', { parameter: ga4.parameter })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    expect(client.updateTag).not.toHaveBeenCalled();
  });
});

describe('gtm_create_tag — evento del SDK repetido', () => {
  const eventTag = (id: string, selector: string) => ({
    type: 'html',
    parameter: [
      {
        type: 'template',
        key: 'html',
        value: `<script>window.tracker.registerEvent({ id: '${id}', name: 'cta_click', trigger: 'click', selector: '${selector}' });</script>`,
      },
    ],
  });
  const create = async (selector: string) => {
    const client = fakeClient({
      listTags: vi.fn().mockResolvedValue([{ tagId: '7', name: 'CTA', ...eventTag('a', '#cta') }]),
      listTriggers: vi.fn().mockResolvedValue([{ triggerId: 'trg-page', type: 'pageview' }]),
    });
    vi.mocked(getGtmClient).mockReturnValue(client as never);
    const created = await gtm_create_tag('demo', 'ws1', {
      name: 'CTA 2',
      ...eventTag('b', selector),
      firingTriggerId: ['trg-page'],
    });
    expect(client.createTag).toHaveBeenCalled();
    return created.warnings ?? [];
  };

  it('lo crea y avisa con el nombre del otro tag', async () => {
    expect(await create('#cta')).toEqual([expect.stringContaining('«CTA»')]);
  });

  it('no avisa con otro selector', async () => {
    expect(await create('#otro')).toEqual([]);
  });
});

describe('gtm_create_tag — type de plantilla de galería', () => {
  // `cvt_<id>` solo lo conoce GTM: el modelo manda `gallery` + `platform` y se resuelve aquí.
  const GALLERY_ALIAS = `demo-gallery-${Math.random()}`;
  const META_TEMPLATE = {
    templateId: '36',
    name: 'Meta Pixel',
    galleryReference: {
      owner: 'facebook',
      repository: 'GoogleTagManager-WebTemplate-For-FacebookPixel',
      galleryTemplateId: '5RM3Q',
    },
  };

  it('resuelve el sentinel al type real y el tag se crea con `cvt_<galleryTemplateId>`', async () => {
    await grantPlatformConsent({
      propertyAlias: GALLERY_ALIAS,
      platform: 'meta',
      galleryOwner: 'facebook',
      galleryRepository: 'GoogleTagManager-WebTemplate-For-FacebookPixel',
      consentedBy: 'persona@ejemplo.com',
    });
    const client = fakeClient({ listTemplates: vi.fn().mockResolvedValue([META_TEMPLATE]) });
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await gtm_create_tag(GALLERY_ALIAS, 'ws1', {
      name: 'Meta - Compra',
      type: 'gallery',
      platform: 'meta',
      parameter: [],
    });

    expect(client.createTag).toHaveBeenCalledWith(
      property,
      'ws1',
      expect.objectContaining({ type: 'cvt_5RM3Q', name: 'Meta - Compra' })
    );
    // Ya estaba instalada: no se toca la galería.
    expect(client.importTemplateFromGallery).not.toHaveBeenCalled();
  });

  it('un type "gallery" sin platform falla cerrado, sin llamar a GTM', async () => {
    const client = fakeClient();
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await expect(
      gtm_create_tag(GALLERY_ALIAS, 'ws1', { name: 'Mal', type: 'gallery', parameter: [] })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(client.createTag).not.toHaveBeenCalled();
  });

  it('un `cvt_` explícito que no corresponde a ninguna plantilla instalada falla cerrado', async () => {
    const client = fakeClient({ listTemplates: vi.fn().mockResolvedValue([]) });
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await expect(
      gtm_create_tag(GALLERY_ALIAS, 'ws1', { name: 'Inventado', type: 'cvt_ZZZZZ', parameter: [] })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(client.createTag).not.toHaveBeenCalled();
  });

  it('un tag nativo (la base de TikTok, Custom HTML) no pasa por plantillas', async () => {
    const client = fakeClient();
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await gtm_create_tag(GALLERY_ALIAS, 'ws1', { name: 'TikTok - Base', type: 'html', parameter: [] });

    expect(client.createTag).toHaveBeenCalledWith(property, 'ws1', expect.objectContaining({ type: 'html' }));
    expect(client.listTemplates).not.toHaveBeenCalled();
  });

  it('gtm_update_tag con patch de type resuelve el sentinel igual que el create', async () => {
    await grantPlatformConsent({
      propertyAlias: GALLERY_ALIAS,
      platform: 'meta',
      galleryOwner: 'facebook',
      galleryRepository: 'GoogleTagManager-WebTemplate-For-FacebookPixel',
      consentedBy: 'persona@ejemplo.com',
    });
    const client = fakeClient({ listTemplates: vi.fn().mockResolvedValue([META_TEMPLATE]) });
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await recordAgentEntity(GALLERY_ALIAS, 'tag', 't1');
    await gtm_update_tag(GALLERY_ALIAS, 'ws1', 't1', { type: 'gallery', platform: 'meta' });

    expect(client.updateTag).toHaveBeenCalledWith(
      property,
      'ws1',
      't1',
      expect.objectContaining({ type: 'cvt_5RM3Q' })
    );
  });
});

describe('gtm_create_tag — referencias {{variable}} en parámetros', () => {
  const REF_ALIAS = `demo-refs-${Math.random()}`;
  const params = (value: string) => ({ parameter: [{ type: 'template', key: 'event', value }] });

  it('rechaza una referencia a una variable que no existe (GTM no falla: manda el texto literal)', async () => {
    const client = fakeClient();
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await expect(
      gtm_create_tag(REF_ALIAS, 'ws1', { name: 'TikTok - Compra', type: 'gaawe', ...params('{{TikTok - Compra}}') })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(client.createTag).not.toHaveBeenCalled();
  });

  it('acepta la referencia cuando la variable existe', async () => {
    const client = fakeClient({
      listVariables: vi.fn().mockResolvedValue([{ variableId: 'v1', name: 'TikTok - Compra', type: 'c' }]),
    });
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await gtm_create_tag(REF_ALIAS, 'ws1', {
      name: 'TikTok - Compra',
      type: 'gaawe',
      ...params('{{TikTok - Compra}}'),
    });

    expect(client.createTag).toHaveBeenCalled();
  });

  it('acepta una variable integrada habilitada (ej. Page URL) sin exigir una definida', async () => {
    const client = fakeClient({
      listBuiltInVariables: vi.fn().mockResolvedValue([{ name: 'Page URL', type: 'PAGE_URL' }]),
    });
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await gtm_create_tag(REF_ALIAS, 'ws1', { name: 'ok', type: 'gaawe', ...params('{{Page URL}}') });

    expect(client.createTag).toHaveBeenCalled();
  });

  it('busca las referencias también en parámetros anidados (list/map)', async () => {
    const client = fakeClient();
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await expect(
      gtm_create_tag(REF_ALIAS, 'ws1', {
        name: 'anidado',
        type: 'gaawe',
        parameter: [
          {
            type: 'list',
            key: 'eventParameters',
            list: [{ type: 'template', key: 'value', value: '{{Falta - Algo}}' }],
          },
        ],
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(client.createTag).not.toHaveBeenCalled();
  });
});

describe('gtm_update_tag — validación de Custom HTML sobre el resultado del merge', () => {
  beforeEach(() => recordAgentEntity('demo', 'tag', 't1'));

  it('rechaza si el patch deja el tag (ya existente + patch) con HTML peligroso', async () => {
    const client = fakeClient({
      getTag: vi.fn().mockResolvedValue({
        tagId: 't1',
        type: 'html',
        parameter: [{ type: 'template', key: 'html', value: '<script>ok</script>' }],
      }),
    });
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await expect(
      gtm_update_tag('demo', 'ws1', 't1', {
        parameter: [{ type: 'template', key: 'html', value: '<script>eval("x")</script>' }],
      })
    ).rejects.toMatchObject({ name: 'AppError', code: 'VALIDATION_ERROR' });
    expect(client.updateTag).not.toHaveBeenCalled();
  });

  it('permite el update cuando el tag ya existente es html pero el resultado final sigue siendo válido', async () => {
    const client = fakeClient({
      getTag: vi.fn().mockResolvedValue({
        tagId: 't1',
        type: 'html',
        parameter: [{ type: 'template', key: 'html', value: '<script>ok</script>' }],
      }),
    });
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await gtm_update_tag('demo', 'ws1', 't1', { paused: true });

    expect(client.updateTag).toHaveBeenCalled();
  });

  it('no bloquea cambiar el trigger o el nombre de un tag ajeno que no es ES5 si no se toca su código', async () => {
    const parameter = [{ type: 'template', key: 'html', value: '<script>const a = 1;</script>' }];
    const client = fakeClient({ getTag: vi.fn().mockResolvedValue({ tagId: 't1', type: 'html', parameter }) });
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await gtm_update_tag('demo', 'ws1', 't1', { firingTriggerId: ['7'], name: 'otro' });
    await gtm_update_tag('demo', 'ws1', 't1', {
      parameter: [...parameter, { type: 'boolean', key: 'supportDocumentWrite', value: 'false' }],
    });

    expect(client.updateTag).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['el trigger', { firingTriggerId: ['7'] }],
    ['el tipo', { type: 'html' }],
  ])('rechaza cambiar %s de un tag con HTML peligroso aunque no cambie su código', async (_name, patch) => {
    const client = fakeClient({
      getTag: vi.fn().mockResolvedValue({
        tagId: 't1',
        type: 'html',
        parameter: [{ type: 'template', key: 'html', value: '<script>eval("x")</script>' }],
      }),
    });
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await expect(gtm_update_tag('demo', 'ws1', 't1', patch)).rejects.toThrow(/eval/);
    expect(client.updateTag).not.toHaveBeenCalled();
    await gtm_update_tag('demo', 'ws1', 't1', { name: 'otro', paused: true });
    expect(client.updateTag).toHaveBeenCalledTimes(1);
  });

  it('exige ES5 al cambiar el código de un tag', async () => {
    const client = fakeClient({
      getTag: vi.fn().mockResolvedValue({
        tagId: 't1',
        type: 'html',
        parameter: [{ type: 'template', key: 'html', value: '<script>const a = 1;</script>' }],
      }),
    });
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await expect(
      gtm_update_tag('demo', 'ws1', 't1', {
        parameter: [{ type: 'template', key: 'html', value: '<script>const a = 2;</script>' }],
      })
    ).rejects.toThrow(/`const`/);
    expect(client.updateTag).not.toHaveBeenCalled();
  });
});

describe('gtm_delete_tag / gtm_delete_trigger / gtm_delete_variable', () => {
  beforeEach(async () => {
    for (const [type, id] of [
      ['tag', 't1'],
      ['tag', 't9'],
      ['trigger', 'trg-1'],
      ['variable', 'var-1'],
    ] as const)
      await recordAgentEntity('demo', type, id);
  });

  it('gtm_delete_tag borra el tag y su registro de atribución', async () => {
    const client = fakeClient();
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    expect(isManagedEntity('demo', 'tag', 't1')).toBe(true);
    await gtm_delete_tag('demo', 'ws1', 't1');

    expect(client.deleteTag).toHaveBeenCalledWith(property, 'ws1', 't1');
    expect(isManagedEntity('demo', 'tag', 't1')).toBe(false);
    expect(isManagedEntity('demo', 'tag', 't9')).toBe(true);
  });

  it('gtm_delete_tag descarta los pending items del tag (no quedan huérfanos apuntando a la nada)', async () => {
    const client = fakeClient();
    vi.mocked(getGtmClient).mockReturnValue(client as never);
    const { id } = await registerPendingItem(
      'demo',
      'ws1',
      { entityType: 'tag', entityId: 't9', entityName: '[Agent] evento' },
      { baseUrl: 'https://ejemplo.com', interactions: [], expectedEvent: 'generate_lead' }
    );

    await gtm_delete_tag('demo', 'ws1', 't9');

    expect(readState().pendingItems.some((item) => item.id === id)).toBe(false);
  });

  it('gtm_delete_trigger borra el trigger cuando ningún tag lo referencia', async () => {
    const client = fakeClient();
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await gtm_delete_trigger('demo', 'ws1', 'trg-1');

    expect(client.listTags).toHaveBeenCalled();
    expect(client.deleteTrigger).toHaveBeenCalledWith(property, 'ws1', 'trg-1');
  });

  it('gtm_delete_trigger falla cerrado si algún tag todavía lo referencia (firingTriggerId), sin borrar nada', async () => {
    const client = fakeClient({
      listTags: vi.fn().mockResolvedValue([
        {
          tagId: 't1',
          name: '[Agent] tag usa trigger',
          firingTriggerId: ['trg-1'],
        },
      ]),
    });
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await expect(gtm_delete_trigger('demo', 'ws1', 'trg-1')).rejects.toMatchObject({
      name: 'AppError',
      code: 'VALIDATION_ERROR',
      message: expect.stringContaining('tag usa trigger'),
    });
    expect(client.deleteTrigger).not.toHaveBeenCalled();
  });

  it('gtm_delete_variable borra la variable cuando ningún tag la referencia', async () => {
    const client = fakeClient();
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await gtm_delete_variable('demo', 'ws1', 'var-1');

    expect(client.deleteVariable).toHaveBeenCalledWith(property, 'ws1', 'var-1');
  });

  it('gtm_delete_variable falla cerrado si algún tag todavía la referencia ({{nombre}}), sin borrar nada', async () => {
    const client = fakeClient({
      listTags: vi.fn().mockResolvedValue([
        {
          tagId: 't1',
          name: '[Agent] tag usa variable',
          parameter: [{ type: 'template', key: 'html', value: '{{var-1}}' }],
        },
      ]),
      listVariables: vi.fn().mockResolvedValue([
        {
          variableId: 'var-1',
          name: 'var-1',
        },
      ]),
    });
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await expect(gtm_delete_variable('demo', 'ws1', 'var-1')).rejects.toMatchObject({
      name: 'AppError',
      code: 'VALIDATION_ERROR',
      message: expect.stringContaining('tag usa variable'),
    });
    expect(client.deleteVariable).not.toHaveBeenCalled();
  });
});

describe('gtm_adopt_entity: mueve a la carpeta del agente y registra, sin cambiar el nombre', () => {
  it('adopta un tag: NO lo renombra, lo mueve a la carpeta del agente y lo registra', async () => {
    const client = fakeClient({ getTag: vi.fn().mockResolvedValue({ tagId: 't1', name: 'tag sin prefijo' }) });
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await gtm_adopt_entity('demo', 'ws1', 'tag', 't1');

    expect(client.updateTag).not.toHaveBeenCalled();
    expect(client.moveEntityToFolder).toHaveBeenCalledWith(property, 'ws1', 'folder-1', { tagId: ['t1'] });
  });

  it('adopta un tag que ya venía con el prefijo legado [Agent]: tampoco lo renombra', async () => {
    const client = fakeClient({ getTag: vi.fn().mockResolvedValue({ tagId: 't1', name: '[Agent] ya prefijado' }) });
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await gtm_adopt_entity('demo', 'ws1', 'tag', 't1');

    expect(client.updateTag).not.toHaveBeenCalled();
    expect(client.moveEntityToFolder).toHaveBeenCalledWith(property, 'ws1', 'folder-1', { tagId: ['t1'] });
  });

  it('adopta un trigger: lo lee como trigger y no modifica nada', async () => {
    const client = fakeClient({
      getTrigger: vi.fn().mockResolvedValue({ triggerId: 'trg-1', name: 'trigger suelto' }),
    });
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await gtm_adopt_entity('demo', 'ws1', 'trigger', 'trg-1');

    expect(client.getTrigger).toHaveBeenCalled();
    expect(client.updateTrigger).not.toHaveBeenCalled();
    expect(client.updateTag).not.toHaveBeenCalled();
    expect(client.moveEntityToFolder).toHaveBeenCalledWith(property, 'ws1', 'folder-1', { triggerId: ['trg-1'] });
  });

  it('adopta una variable sin cambiarla: solo la registra y la mueve a la carpeta', async () => {
    const client = fakeClient({
      getVariable: vi.fn().mockResolvedValue({ variableId: 'var-1', name: 'variable suelta' }),
    });
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await gtm_adopt_entity('demo', 'ws1', 'variable', 'var-1');

    expect(isManagedEntity('demo', 'variable', 'var-1')).toBe(true);
    expect(client.moveEntityToFolder).toHaveBeenCalledWith(property, 'ws1', 'folder-1', { variableId: ['var-1'] });
  });
});

describe('gtm_create_version — chequeo de conflictos de workspace', () => {
  it('crea la versión normalmente cuando el workspace está sincronizado (sin conflictos)', async () => {
    const client = fakeClient();
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    const result = await gtm_create_version('demo', 'ws1', 'v-nueva');

    expect(client.syncWorkspace).toHaveBeenCalledWith(property, 'ws1');
    expect(client.createVersion).toHaveBeenCalledWith(property, 'ws1', 'v-nueva');
    expect(result).toEqual({ containerVersionId: 'v1' });
  });

  it('rechaza crear la versión si el workspace tiene conflictos de merge sin resolver, sin llamar a createVersion', async () => {
    const client = fakeClient({
      syncWorkspace: vi.fn().mockResolvedValue({
        mergeConflict: [{ entityInWorkspace: { tag: { tagId: 't1', name: 'x' } } }],
      }),
    });
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await expect(gtm_create_version('demo', 'ws1', 'v-nueva')).rejects.toMatchObject({
      name: 'AppError',
      code: 'GTM_CONFLICT',
    });
    expect(client.createVersion).not.toHaveBeenCalled();
  });
});

describe('gtm_create_version — reapunta el workspace que GTM borra', () => {
  // GTM borra el workspace al crear una versión y deja uno nuevo por defecto.
  it('deja activeWorkspaceId en la default NUEVA cuando el workspace versionado era el activo', async () => {
    const alias = `create-version-activo-${Math.random()}`;
    await setActiveWorkspace(alias, 'ws1');
    vi.mocked(getProperty).mockResolvedValue({ ...property, alias, activeWorkspaceId: 'ws1' } as never);
    const client = fakeClient();
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await gtm_create_version(alias, 'ws1', 'v-nueva');

    expect(propertyState(alias).activeWorkspaceId).toBe('ws-rotada');
  });

  it('si no se puede leer la default nueva, conserva el activo y el siguiente uso pasa a la nueva', async () => {
    const alias = `create-version-sin-default-${Math.random()}`;
    await setActiveWorkspace(alias, 'ws1');
    vi.mocked(getProperty).mockResolvedValue({ ...property, alias, activeWorkspaceId: 'ws1' } as never);
    const client = fakeClient({
      listWorkspaces: vi.fn().mockRejectedValue(new Error('GTM no respondió')),
    });
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await gtm_create_version(alias, 'ws1', 'v-nueva');

    // Olvidarlo dejaría sus pendientes sin dueño: así se sabe de dónde moverlos.
    expect(propertyState(alias).activeWorkspaceId).toBe('ws1');
    vi.mocked(getGtmClient).mockReturnValue(fakeClient() as never);
    expect(await gtm_get_or_create_active_workspace(alias)).toEqual({ workspaceId: 'ws-rotada' });
  });
});
