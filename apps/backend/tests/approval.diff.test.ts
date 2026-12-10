/**
 * Ver REQUIREMENTS.md "④ Panel de aprobación" — jsondiffpatch estaba
 * instalada desde TECH_STACK.md pero sin usarse en ningún lado hasta este
 * módulo. Se mockea GtmClient — el diff en sí es la parte a probar, no
 * googleapis.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../src/gtm/client.js', async () => {
  const actual = await vi.importActual<typeof import('../src/gtm/client.js')>('../src/gtm/client.js');
  return { ...actual, getGtmClientForCredential: vi.fn(), getProperty: vi.fn() };
});

import { getGtmClientForCredential, getProperty } from '../src/gtm/client.js';
import { computeWorkspaceDiff } from '../src/approval/diff.js';
import { recordAgentEntity, setPauseReason } from '../src/gtm/attribution.js';

const property = {
  alias: 'demo',
  accountId: 'acc1',
  containerId: 'cont1',
  credentialsRef: 'ref',
  activeWorkspaceId: 'ws1',
  qaEnvironmentId: null,
};

describe('computeWorkspaceDiff', () => {
  it('si nunca se publicó nada, todo el workspace aparece como agregado', async () => {
    vi.mocked(getProperty).mockResolvedValue(property as never);
    vi.mocked(getGtmClientForCredential).mockReturnValue({
      listTags: vi.fn().mockResolvedValue([{ tagId: 't1', name: '[Agent] GA4' }]),
      listTriggers: vi.fn().mockResolvedValue([]),
      listVariables: vi.fn().mockResolvedValue([]),
      getLiveVersion: vi.fn().mockRejectedValue(new Error('no hay versión publicada')),
    } as never);

    const result = await computeWorkspaceDiff('demo', 'ws1');

    expect(result.live).toEqual({ tags: [], triggers: [], variables: [] });
    expect(result.liveStatus).toBe('unavailable');
    expect(result.workspace.tags).toHaveLength(1);
    expect(result.delta).toBeDefined();
  });

  it('detecta qué tag se agregó respecto de la versión publicada', async () => {
    vi.mocked(getProperty).mockResolvedValue(property as never);
    vi.mocked(getGtmClientForCredential).mockReturnValue({
      listTags: vi.fn().mockResolvedValue([
        { tagId: 't1', name: '[Agent] GA4 - existente' },
        { tagId: 't2', name: '[Agent] GA4 - nuevo' },
      ]),
      listTriggers: vi.fn().mockResolvedValue([]),
      listVariables: vi.fn().mockResolvedValue([]),
      getLiveVersion: vi.fn().mockResolvedValue({
        containerVersionId: 'v1',
        tag: [{ tagId: 't1', name: '[Agent] GA4 - existente' }],
        trigger: [],
        variable: [],
      }),
    } as never);

    const result = await computeWorkspaceDiff('demo', 'ws1');

    expect(result.liveStatus).toBe('available');
    expect(result.live.tags).toHaveLength(1);
    expect(result.workspace.tags).toHaveLength(2);
    expect(result.delta).toBeDefined();
  });

  it('sin cambios, el delta es undefined (jsondiffpatch no reporta diferencias)', async () => {
    const sameTags = [{ tagId: 't1', name: '[Agent] GA4' }];
    vi.mocked(getProperty).mockResolvedValue(property as never);
    vi.mocked(getGtmClientForCredential).mockReturnValue({
      listTags: vi.fn().mockResolvedValue(sameTags),
      listTriggers: vi.fn().mockResolvedValue([]),
      listVariables: vi.fn().mockResolvedValue([]),
      getLiveVersion: vi.fn().mockResolvedValue({ containerVersionId: 'v1', tag: sameTags, trigger: [], variable: [] }),
    } as never);

    const result = await computeWorkspaceDiff('demo', 'ws1');

    expect(result.liveStatus).toBe('available');
    expect(result.delta).toBeUndefined();
  });
});

describe('computeWorkspaceDiff — customHtmlDiffs (diff de texto plano, ver TECH_STACK.md)', () => {
  it('diff línea por línea cuando cambia el contenido de un Custom HTML existente', async () => {
    vi.mocked(getProperty).mockResolvedValue(property as never);
    vi.mocked(getGtmClientForCredential).mockReturnValue({
      listTags: vi
        .fn()
        .mockResolvedValue([
          {
            tagId: 't1',
            name: '[Agent] Pixel',
            type: 'html',
            parameter: [{ type: 'template', key: 'html', value: '<script>a();</script>' }],
          },
        ]),
      listTriggers: vi.fn().mockResolvedValue([]),
      listVariables: vi.fn().mockResolvedValue([]),
      getLiveVersion: vi.fn().mockResolvedValue({
        containerVersionId: 'v1',
        tag: [
          {
            tagId: 't1',
            name: '[Agent] Pixel',
            type: 'html',
            parameter: [{ type: 'template', key: 'html', value: '<script>b();</script>' }],
          },
        ],
        trigger: [],
        variable: [],
      }),
    } as never);

    const result = await computeWorkspaceDiff('demo', 'ws1');

    expect(result.customHtmlDiffs).toHaveLength(1);
    // El Panel de aprobación le muestra el estado del workspace a un humano,
    // no es una vista técnica para el modelo — el prefijo [Agent] se
    // despoja acá (a diferencia de otras vistas más "de bajo nivel").
    expect(result.customHtmlDiffs[0]).toMatchObject({ tagId: 't1', tagName: 'Pixel' });
    expect(result.customHtmlDiffs[0].changes.some((c) => c.removed)).toBe(true);
    expect(result.customHtmlDiffs[0].changes.some((c) => c.added)).toBe(true);
  });

  it('un Custom HTML nuevo aparece con todo el contenido como agregado', async () => {
    vi.mocked(getProperty).mockResolvedValue(property as never);
    vi.mocked(getGtmClientForCredential).mockReturnValue({
      listTags: vi
        .fn()
        .mockResolvedValue([
          {
            tagId: 't1',
            name: '[Agent] Nuevo',
            type: 'html',
            parameter: [{ type: 'template', key: 'html', value: '<script>x();</script>' }],
          },
        ]),
      listTriggers: vi.fn().mockResolvedValue([]),
      listVariables: vi.fn().mockResolvedValue([]),
      getLiveVersion: vi.fn().mockRejectedValue(new Error('no hay versión publicada')),
    } as never);

    const result = await computeWorkspaceDiff('demo', 'ws1');

    expect(result.customHtmlDiffs).toHaveLength(1);
    expect(result.customHtmlDiffs[0].changes.every((c) => !c.removed)).toBe(true);
  });

  it('no incluye tags que no son de tipo html', async () => {
    vi.mocked(getProperty).mockResolvedValue(property as never);
    vi.mocked(getGtmClientForCredential).mockReturnValue({
      listTags: vi.fn().mockResolvedValue([{ tagId: 't1', name: '[Agent] GA4', type: 'gaawe', parameter: [] }]),
      listTriggers: vi.fn().mockResolvedValue([]),
      listVariables: vi.fn().mockResolvedValue([]),
      getLiveVersion: vi.fn().mockRejectedValue(new Error('no hay versión publicada')),
    } as never);

    const result = await computeWorkspaceDiff('demo', 'ws1');

    expect(result.customHtmlDiffs).toEqual([]);
  });

  it('sin cambios en el HTML, no aparece en customHtmlDiffs', async () => {
    const html = [{ type: 'template', key: 'html', value: '<script>igual();</script>' }];
    vi.mocked(getProperty).mockResolvedValue(property as never);
    vi.mocked(getGtmClientForCredential).mockReturnValue({
      listTags: vi.fn().mockResolvedValue([{ tagId: 't1', name: '[Agent] Pixel', type: 'html', parameter: html }]),
      listTriggers: vi.fn().mockResolvedValue([]),
      listVariables: vi.fn().mockResolvedValue([]),
      getLiveVersion: vi
        .fn()
        .mockResolvedValue({
          containerVersionId: 'v1',
          tag: [{ tagId: 't1', name: '[Agent] Pixel', type: 'html', parameter: html }],
          trigger: [],
          variable: [],
        }),
    } as never);

    const result = await computeWorkspaceDiff('demo', 'ws1');

    expect(result.customHtmlDiffs).toEqual([]);
  });
});

describe('computeWorkspaceDiff — nombres visibles y pauseReasons (REQUIREMENTS.md "④")', () => {
  it('despoja el prefijo [Agent] de los nombres de tags/triggers/variables mostrados', async () => {
    vi.mocked(getProperty).mockResolvedValue(property as never);
    vi.mocked(getGtmClientForCredential).mockReturnValue({
      listTags: vi.fn().mockResolvedValue([{ tagId: 't1', name: '[Agent] GA4 - generate_lead' }]),
      listTriggers: vi.fn().mockResolvedValue([{ triggerId: 'tr1', name: '[Agent] Click CTA' }]),
      listVariables: vi.fn().mockResolvedValue([{ variableId: 'v1', name: '[Agent] dlv - form_id' }]),
      getLiveVersion: vi.fn().mockRejectedValue(new Error('no hay versión publicada')),
    } as never);

    const result = await computeWorkspaceDiff('demo', 'ws1');

    expect(result.workspace.tags[0].name).toBe('GA4 - generate_lead');
    expect(result.workspace.triggers[0].name).toBe('Click CTA');
    expect(result.workspace.variables[0].name).toBe('dlv - form_id');
  });

  it('incluye el motivo guardado para cada tag actualmente pausado', async () => {
    const tagId = `t-${Math.random()}`;
    await recordAgentEntity('demo', 'tag', tagId);
    await setPauseReason('demo', tagId, 'el evento no llegó al dataLayer tras 3 intentos');
    vi.mocked(getProperty).mockResolvedValue(property as never);
    vi.mocked(getGtmClientForCredential).mockReturnValue({
      listTags: vi.fn().mockResolvedValue([{ tagId, name: '[Agent] GA4', paused: true }]),
      listTriggers: vi.fn().mockResolvedValue([]),
      listVariables: vi.fn().mockResolvedValue([]),
      getLiveVersion: vi.fn().mockRejectedValue(new Error('no hay versión publicada')),
    } as never);

    const result = await computeWorkspaceDiff('demo', 'ws1');

    expect(result.pauseReasons[tagId]).toBe('el evento no llegó al dataLayer tras 3 intentos');
  });

  it('no incluye motivos de tags que no están pausados', async () => {
    vi.mocked(getProperty).mockResolvedValue(property as never);
    vi.mocked(getGtmClientForCredential).mockReturnValue({
      listTags: vi.fn().mockResolvedValue([{ tagId: 't1', name: '[Agent] GA4', paused: false }]),
      listTriggers: vi.fn().mockResolvedValue([]),
      listVariables: vi.fn().mockResolvedValue([]),
      getLiveVersion: vi.fn().mockRejectedValue(new Error('no hay versión publicada')),
    } as never);

    const result = await computeWorkspaceDiff('demo', 'ws1');

    expect(result.pauseReasons).toEqual({});
  });
});
