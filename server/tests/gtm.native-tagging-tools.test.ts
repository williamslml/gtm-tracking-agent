/** Herramientas del estilo nativo: triggers, variables integradas y Custom HTML según los estilos de la propiedad. */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/gtm/client.js', async () => {
  const actual = await vi.importActual<typeof import('../src/gtm/client.js')>('../src/gtm/client.js');
  return { ...actual, getGtmClient: vi.fn(), getProperty: vi.fn() };
});
vi.mock('../src/gtm/tag-context.js', () => ({
  resolveContextHeadIds: vi
    .fn()
    .mockResolvedValue([{ entityType: 'tag', entityId: 't1', entityName: 'GA4 - cta_click' }]),
}));
vi.mock('../src/gtm/pending-items.js', async () => {
  const actual = await vi.importActual<typeof import('../src/gtm/pending-items.js')>('../src/gtm/pending-items.js');
  return {
    ...actual,
    registerPendingItem: vi.fn(),
    getMostRecentPendingItemForEntity: vi.fn().mockResolvedValue(null),
  };
});

import { getGtmClient, getProperty } from '../src/gtm/client.js';
import { registerPendingItem } from '../src/gtm/pending-items.js';
import {
  gtm_create_tag,
  gtm_create_trigger,
  gtm_enable_built_in_variables,
  gtm_register_pending_item,
  gtm_update_trigger,
} from '../src/mcp/tools/gtm.tools.js';
import { recordAgentEntity } from '../src/gtm/attribution.js';
import type { TaggingStyle } from '../src/gtm/tagging-style.js';

function propertyWith(taggingStyles: TaggingStyle[]) {
  return {
    alias: 'demo',
    accountId: 'acc1',
    containerId: 'cont1',
    activeWorkspaceId: 'ws1',
    qaEnvironmentId: null,
    containerPublicId: null,
    baseUrl: 'https://sitio.com',
    description: null,
    trackingSdkTagId: null,
    taggingStyles,
  };
}

function fakeClient(overrides: Record<string, unknown> = {}) {
  return {
    createTrigger: vi.fn().mockResolvedValue({ triggerId: 'trg-1', name: '[Agent] Clic CTA', type: 'click' }),
    getTrigger: vi.fn(),
    updateTrigger: vi.fn().mockImplementation((_p, _w, triggerId, body) => Promise.resolve({ triggerId, ...body })),
    listBuiltInVariables: vi.fn().mockResolvedValue([{ type: 'pageUrl', name: 'Page URL' }]),
    createBuiltInVariables: vi.fn().mockResolvedValue([]),
    createTag: vi.fn().mockResolvedValue({ tagId: 't1', name: '[Agent] tag' }),
    getTag: vi.fn().mockResolvedValue({ tagId: 't1', name: '[Agent] tag', type: 'gaawe' }),
    listTags: vi.fn().mockResolvedValue([]),
    listTriggers: vi.fn().mockResolvedValue([]),
    listVariables: vi.fn().mockResolvedValue([]),
    listTemplates: vi.fn().mockResolvedValue([]),
    listFolders: vi.fn().mockResolvedValue([{ folderId: 'folder-1', name: 'GTM Tracking Agent' }]),
    createFolder: vi.fn(),
    moveEntityToFolder: vi.fn().mockResolvedValue(undefined),
    listWorkspaces: vi.fn(),
    createWorkspace: vi.fn(),
    getLiveVersion: vi.fn(),
    ...overrides,
  };
}

const CLICK_FILTER = [
  {
    type: 'cssSelector',
    parameter: [
      { type: 'template', key: 'arg0', value: '{{Click Element}}' },
      { type: 'template', key: 'arg1', value: '#cta-comprar' },
    ],
  },
];

beforeEach(async () => {
  vi.clearAllMocks();
  vi.mocked(getGtmClient).mockReturnValue(fakeClient() as never);
  for (const id of ['trg-1', 'trg-2']) await recordAgentEntity('demo', 'trigger', id);
  vi.mocked(getProperty).mockResolvedValue(propertyWith(['native']) as never);
});

describe('gtm_create_trigger con triggers nativos', () => {
  it('habilita las integradas que faltan antes de crear y manda el tipo de la API', async () => {
    const client = fakeClient();
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await gtm_create_trigger('demo', 'ws1', { name: 'Clic CTA', type: 'CLICK', filter: CLICK_FILTER });

    expect(client.createBuiltInVariables).toHaveBeenCalledWith(expect.anything(), 'ws1', ['clickElement']);
    expect(client.createTrigger).toHaveBeenCalledWith(
      expect.anything(),
      'ws1',
      expect.objectContaining({ type: 'click', filter: CLICK_FILTER })
    );
    expect(client.createBuiltInVariables.mock.invocationCallOrder[0]).toBeLessThan(
      client.createTrigger.mock.invocationCallOrder[0]
    );
  });

  it('no escribe nada en GTM si el selector no es válido', async () => {
    const client = fakeClient();
    vi.mocked(getGtmClient).mockReturnValue(client as never);
    const badFilter = [
      { ...CLICK_FILTER[0], parameter: [CLICK_FILTER[0].parameter[0], { type: 'template', key: 'arg1', value: '' }] },
    ];

    await expect(
      gtm_create_trigger('demo', 'ws1', { name: 'x', type: 'click', filter: badFilter })
    ).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    expect(client.createTrigger).not.toHaveBeenCalled();
    expect(client.createBuiltInVariables).not.toHaveBeenCalled();
  });
});

describe('gtm_enable_built_in_variables', () => {
  it('es idempotente: solo crea las que faltan', async () => {
    const client = fakeClient();
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    const result = await gtm_enable_built_in_variables('demo', 'ws1', [
      'Page URL',
      'Click Text',
      'clickText',
      'Form ID',
    ]);

    expect(result).toEqual({ enabled: ['clickText', 'formId'], alreadyEnabled: ['pageUrl'] });
    expect(client.createBuiltInVariables).toHaveBeenCalledWith(expect.anything(), 'ws1', ['clickText', 'formId']);
  });

  it('rechaza variables fuera de la lista cerrada', async () => {
    const client = fakeClient();
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await expect(gtm_enable_built_in_variables('demo', 'ws1', ['Debug Mode'])).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    expect(client.createBuiltInVariables).not.toHaveBeenCalled();
  });
});

describe('gtm_update_trigger', () => {
  it('al cambiar de tipo descarta los campos del tipo anterior', async () => {
    const client = fakeClient({
      getTrigger: vi.fn().mockResolvedValue({
        triggerId: 'trg-1',
        name: '[Agent] Evento',
        type: 'customEvent',
        fingerprint: 'f1',
        customEventFilter: [{ type: 'equals', parameter: [] }],
      }),
    });
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await gtm_update_trigger('demo', 'ws1', 'trg-1', { type: 'click', filter: CLICK_FILTER });

    const body = client.updateTrigger.mock.calls[0][3];
    expect(body).toMatchObject({
      triggerId: 'trg-1',
      name: '[Agent] Evento',
      type: 'click',
      filter: CLICK_FILTER,
      fingerprint: 'f1',
    });
    expect(body.customEventFilter).toBeUndefined();
  });

  it('sin cambio de tipo conserva lo que no llega en el parche', async () => {
    const client = fakeClient({
      getTrigger: vi.fn().mockResolvedValue({
        triggerId: 'trg-2',
        name: '[Agent] Enlace',
        type: 'linkClick',
        waitForTags: { type: 'boolean', value: 'true' },
      }),
    });
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await gtm_update_trigger('demo', 'ws1', 'trg-2', { filter: CLICK_FILTER });

    expect(client.updateTrigger.mock.calls[0][3]).toMatchObject({
      type: 'linkClick',
      waitForTags: { type: 'boolean', value: 'true' },
      filter: CLICK_FILTER,
    });
  });
});

describe('Custom HTML según los estilos de la propiedad', () => {
  const HTML_TAG = {
    name: 'Evento',
    type: 'html',
    parameter: [{ type: 'template', key: 'html', value: '<script>console.log("ok")</script>' }],
  };

  it('una propiedad solo nativa no recibe Custom HTML', async () => {
    const client = fakeClient();
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await expect(gtm_create_tag('demo', 'ws1', HTML_TAG)).rejects.toThrow(/solo.* el estilo nativo/);
    expect(client.createTag).not.toHaveBeenCalled();
  });

  it('una propiedad híbrida sí lo admite (eventos con estilo sdk)', async () => {
    vi.mocked(getProperty).mockResolvedValue(propertyWith(['sdk', 'native']) as never);
    const client = fakeClient();
    vi.mocked(getGtmClient).mockReturnValue(client as never);

    await gtm_create_tag('demo', 'ws1', HTML_TAG);

    expect(client.createTag).toHaveBeenCalled();
  });

  it('no deja cargar el SDK por fuera de su instalador, que fija la versión y comprueba el archivo', async () => {
    vi.mocked(getProperty).mockResolvedValue(propertyWith(['sdk', 'native']) as never);
    const client = fakeClient();
    vi.mocked(getGtmClient).mockReturnValue(client as never);
    const value = '<script src="https://cdn.jsdelivr.net/npm/tracking-sdk@latest"></script>';
    await expect(
      gtm_create_tag('demo', 'ws1', { ...HTML_TAG, parameter: [{ type: 'template', key: 'html', value }] })
    ).rejects.toThrow(/gtm_ensure_tracking_sdk_installed/);
    expect(client.createTag).not.toHaveBeenCalled();
  });
});

describe('Vinculación de conversiones', () => {
  it('se agrega con un tag de Ads aunque no llegue platform, y se informa', async () => {
    const created = await gtm_create_tag('demo', 'ws1', {
      name: 'Ads - Compra',
      type: 'awct',
      parameter: [],
      firingTriggerId: ['8'],
    });
    expect(created.alsoCreated).toEqual(['Vinculación de conversiones']);
  });

  it('si no se pudo comprobar, el tag queda creado y se avisa', async () => {
    vi.mocked(getGtmClient).mockReturnValue(
      fakeClient({ listTags: vi.fn().mockRejectedValue(new Error('caído')) }) as never
    );
    const created = await gtm_create_tag('demo', 'ws1', {
      name: 'Ads - Compra',
      type: 'awct',
      parameter: [],
      firingTriggerId: ['8'],
    });
    expect(created.warnings?.join()).toContain('Vinculación de conversiones');
  });
});

describe('gtm_register_pending_item por estilo', () => {
  const nativeSpec = {
    baseUrl: 'https://sitio.com',
    interactions: [{ type: 'click' as const, selector: '#cta-comprar' }],
    expectedEvent: '',
    taggingStyle: 'native' as const,
    platformExpectations: [{ platform: 'ga4', event: 'cta_click', params: { section: 'home' } }],
  };
  const entity = { entityType: 'tag' as const, entityId: 't1', entityName: 'GA4 - cta_click' };

  it('registra un evento nativo con su validación por red', async () => {
    await gtm_register_pending_item('demo', 'ws1', entity, nativeSpec);

    expect(registerPendingItem).toHaveBeenCalledWith(
      'demo',
      'ws1',
      expect.objectContaining({ entityId: 't1' }),
      expect.objectContaining({ taggingStyle: 'native', platformExpectations: nativeSpec.platformExpectations }),
      undefined,
      null,
      { isBase: false }
    );
  });

  it('híbrida: un mismo contenedor registra un evento sdk y otro nativo', async () => {
    vi.mocked(getProperty).mockResolvedValue(propertyWith(['sdk', 'native']) as never);

    await gtm_register_pending_item('demo', 'ws1', entity, nativeSpec);
    await gtm_register_pending_item('demo', 'ws1', entity, {
      baseUrl: 'https://sitio.com',
      interactions: [],
      expectedEvent: 'sdk_event',
      platformExpectations: [{ platform: 'ga4', event: 'sdk_event' }],
    });

    const styles = vi.mocked(registerPendingItem).mock.calls.map((call) => call[3].taggingStyle);
    expect(styles).toEqual(['native', 'sdk']);
  });

  it('rechaza un evento nativo sin el hit esperado, sin registrar nada', async () => {
    await expect(
      gtm_register_pending_item('demo', 'ws1', entity, { ...nativeSpec, platformExpectations: [{ platform: 'ga4' }] })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(registerPendingItem).not.toHaveBeenCalled();
  });
});
