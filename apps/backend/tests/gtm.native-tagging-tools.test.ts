/**
 * Herramientas gtm_* del estilo nativo y sus barreras: activadores nativos con
 * variables integradas, edición de activadores, Custom HTML bloqueado en una
 * propiedad solo nativa, registro de pendientes por estilo y el SDK de
 * tracking que nunca se instala en una propiedad que no lo usa.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/config/app.js', async () => {
  const actual = await vi.importActual<typeof import('../src/config/app.js')>('../src/config/app.js');
  return { ...actual, TRACKING_SDK_URL: 'https://sdk.example.com/v1/tracking-sdk.js' };
});
vi.mock('../src/gtm/client.js', async () => {
  const actual = await vi.importActual<typeof import('../src/gtm/client.js')>('../src/gtm/client.js');
  return { ...actual, getGtmClientForCredential: vi.fn(), getProperty: vi.fn() };
});
// Punto único de decisión del SDK (rol confirmado + estilo sdk): cada caso fija su resultado.
vi.mock('../src/gtm/container-roles.js', async () => {
  const actual = await vi.importActual<typeof import('../src/gtm/container-roles.js')>('../src/gtm/container-roles.js');
  return { ...actual, getSdkRoleGate: vi.fn() };
});
vi.mock('../src/gtm/tag-context.js', () => ({
  resolveContextHeadIds: vi.fn().mockResolvedValue([{ entityType: 'tag', entityId: 't1', entityName: 'GA4 - cta_click' }]),
}));
vi.mock('../src/gtm/pending-items.js', async () => {
  const actual = await vi.importActual<typeof import('../src/gtm/pending-items.js')>('../src/gtm/pending-items.js');
  return { ...actual, registerPendingItem: vi.fn(), getMostRecentPendingItemForEntity: vi.fn().mockResolvedValue(null) };
});

import { getGtmClientForCredential, getProperty } from '../src/gtm/client.js';
import { registerPendingItem } from '../src/gtm/pending-items.js';
import { getSdkRoleGate } from '../src/gtm/container-roles.js';
import {
  gtm_create_tag,
  gtm_create_trigger,
  gtm_enable_built_in_variables,
  gtm_ensure_tracking_sdk_installed,
  gtm_register_pending_item,
  gtm_update_trigger,
} from '../src/mcp/tools/gtm.tools.js';
import { getTrackingSdkStatus, installAndPublishTrackingSdk } from '../src/gtm/sdk-install-and-publish.js';
import type { TaggingStyle } from '../src/gtm/tagging-style.js';

function propertyWith(taggingStyles: TaggingStyle[]) {
  return {
    alias: 'demo',
    accountId: 'acc1',
    containerId: 'cont1',
    credentialsRef: 'ref',
    activeWorkspaceId: 'ws1',
    qaEnvironmentId: null,
    organizationId: null,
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

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getProperty).mockResolvedValue(propertyWith(['native']) as never);
});

describe('gtm_create_trigger con activadores nativos', () => {
  it('habilita las integradas que faltan antes de crear y manda el tipo de la API', async () => {
    const client = fakeClient();
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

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
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);
    const badFilter = [{ ...CLICK_FILTER[0], parameter: [CLICK_FILTER[0].parameter[0], { type: 'template', key: 'arg1', value: '' }] }];

    await expect(gtm_create_trigger('demo', 'ws1', { name: 'x', type: 'click', filter: badFilter })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    expect(client.createTrigger).not.toHaveBeenCalled();
    expect(client.createBuiltInVariables).not.toHaveBeenCalled();
  });
});

describe('gtm_enable_built_in_variables', () => {
  it('es idempotente: solo crea las que faltan', async () => {
    const client = fakeClient();
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    const result = await gtm_enable_built_in_variables('demo', 'ws1', ['Page URL', 'Click Text', 'clickText', 'Form ID']);

    expect(result).toEqual({ enabled: ['clickText', 'formId'], alreadyEnabled: ['pageUrl'] });
    expect(client.createBuiltInVariables).toHaveBeenCalledWith(expect.anything(), 'ws1', ['clickText', 'formId']);
  });

  it('rechaza variables fuera de la lista cerrada', async () => {
    const client = fakeClient();
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    await expect(gtm_enable_built_in_variables('demo', 'ws1', ['Debug Mode'])).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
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
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    await gtm_update_trigger('demo', 'ws1', 'trg-1', { type: 'click', filter: CLICK_FILTER });

    const body = client.updateTrigger.mock.calls[0][3];
    expect(body).toMatchObject({ triggerId: 'trg-1', name: '[Agent] Evento', type: 'click', filter: CLICK_FILTER, fingerprint: 'f1' });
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
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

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
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    await expect(gtm_create_tag('demo', 'ws1', HTML_TAG)).rejects.toThrow(/solo con el estilo nativo/);
    expect(client.createTag).not.toHaveBeenCalled();
  });

  it('una propiedad híbrida sí lo admite (eventos con estilo sdk)', async () => {
    vi.mocked(getProperty).mockResolvedValue(propertyWith(['sdk', 'native']) as never);
    const client = fakeClient();
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    await gtm_create_tag('demo', 'ws1', HTML_TAG);

    expect(client.createTag).toHaveBeenCalled();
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
      null
    );
  });

  it('híbrida: un mismo contenedor registra un evento sdk y otro nativo', async () => {
    vi.mocked(getProperty).mockResolvedValue(propertyWith(['sdk', 'native']) as never);

    await gtm_register_pending_item('demo', 'ws1', entity, nativeSpec);
    await gtm_register_pending_item('demo', 'ws1', entity, { baseUrl: 'https://sitio.com', interactions: [], expectedEvent: 'sdk_event' });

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

describe('SDK de tracking según los estilos', () => {
  it('constructor solo nativo: ni la herramienta del chat ni «Verificar SDK» tocan GTM', async () => {
    vi.mocked(getSdkRoleGate).mockResolvedValue('native-only');
    const client = fakeClient();
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    await expect(gtm_ensure_tracking_sdk_installed('demo', 'ws1')).resolves.toMatchObject({ installed: false, reason: 'not-needed' });
    await expect(installAndPublishTrackingSdk('demo', undefined, 'persona@empresa.com')).resolves.toEqual({ status: 'not-needed' });
    await expect(getTrackingSdkStatus('demo')).resolves.toEqual({ status: 'not-needed' });

    expect(client.listWorkspaces).not.toHaveBeenCalled();
    expect(client.createWorkspace).not.toHaveBeenCalled();
    expect(client.createTag).not.toHaveBeenCalled();
    expect(client.getLiveVersion).not.toHaveBeenCalled();
  });

  it('admite sdk pero el rol no está confirmado: tampoco toca GTM', async () => {
    vi.mocked(getSdkRoleGate).mockResolvedValue('not-confirmed');
    const client = fakeClient();
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    await expect(gtm_ensure_tracking_sdk_installed('demo', 'ws1')).resolves.toMatchObject({ installed: false, reason: 'role-not-confirmed' });
    await expect(installAndPublishTrackingSdk('demo', undefined, 'persona@empresa.com')).resolves.toEqual({ status: 'role-not-confirmed' });
    expect(client.createWorkspace).not.toHaveBeenCalled();
    expect(client.createTag).not.toHaveBeenCalled();
  });

  it('híbrida en un constructor confirmado: el SDK sigue siendo necesario', async () => {
    vi.mocked(getSdkRoleGate).mockResolvedValue('install');
    vi.mocked(getProperty).mockResolvedValue(propertyWith(['sdk', 'native']) as never);
    const client = fakeClient();
    vi.mocked(getGtmClientForCredential).mockReturnValue(client as never);

    await expect(getTrackingSdkStatus('demo')).resolves.toEqual({ status: 'not-installed' });
  });
});
