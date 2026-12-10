/**
 * "Solo pasan los aprobados" (ver src/approval/publish-split.ts): el split de publicación y el pausado
 * ubicado/seginuro (no se pisa una razón HUMANA previa). Usa la DB real en
 * memoria (pending_items, agent_managed_entities) y un GtmClient falso.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  AUTO_PAUSE_REASON,
  computePublishSplit,
  isApprovedForPublish,
  syncPauseState,
} from '../src/approval/publish-split.js';
import { getGtmClientForCredential, getProperty } from '../src/gtm/client.js';
import { gtm_pause_tag, gtm_unpause_tag } from '../src/mcp/tools/gtm.tools.js';
import { recordAgentEntity, setPauseReason } from '../src/gtm/attribution.js';
import { registerPendingItem, updatePendingItemQaResult } from '../src/gtm/pending-items.js';
import { AppError } from '../src/lib/errors.js';
import { db } from '../src/db/client.js';
import { pendingItems } from '../src/db/schema.js';

vi.mock('../src/gtm/client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/gtm/client.js')>();
  return { ...actual, getGtmClientForCredential: vi.fn(), getProperty: vi.fn() };
});
vi.mock('../src/gtm/credentials.js', () => ({
  resolveAgentCredential: vi.fn(async () => ({ source: 'service_account' })),
}));
vi.mock('../src/mcp/tools/gtm.tools.js', () => ({
  gtm_pause_tag: vi.fn(async () => ({ paused: true })),
  gtm_unpause_tag: vi.fn(async () => ({ paused: false })),
}));

const ALIAS = `split-test-${Math.random()}`;
const WORKSPACE_ID = 'ws-split';

const property = { alias: ALIAS, accountId: 'acc', containerId: 'cont', credentialsRef: 'ref' };

async function registerTagForQa(tagId: string, eventName: string): Promise<string> {
  const { id } = await registerPendingItem(
    ALIAS,
    WORKSPACE_ID,
    { entityType: 'tag', entityId: tagId, entityName: `[Agent] GA4 - ${eventName}` },
    { baseUrl: 'x', interactions: [], expectedEvent: eventName }
  );
  return id;
}

async function markRejected(id: string): Promise<void> {
  await db.update(pendingItems).set({ rejectedAt: new Date() }).where(eq(pendingItems.id, id));
}

interface TagSpec {
  tagId: string;
  name: string;
  paused?: boolean;
}

function tagOf(spec: TagSpec) {
  return { tagId: spec.tagId, name: spec.name, type: 'gaawe', paused: spec.paused === true };
}

let workspaceTags: TagSpec[];
let liveTags: TagSpec[];

beforeEach(async () => {
  vi.clearAllMocks();
  workspaceTags = [];
  liveTags = [];
  vi.mocked(getGtmClientForCredential).mockReturnValue({
    listTags: vi.fn(async () => workspaceTags.map(tagOf)),
    getLiveVersion: vi.fn(async () => ({ tag: liveTags.map(tagOf) })),
  } as never);
  vi.mocked(getProperty).mockResolvedValue(property as never);
  // El pausado/des-pausado real muta el workspace — el mock del GTM simula eso
  // para que un segundo sync sea idempotente (si no, vería el tag activo otra vez).
  vi.mocked(gtm_pause_tag).mockImplementation(async (_alias, _ws, tagId) => {
    const tag = workspaceTags.find((t) => t.tagId === tagId);
    if (tag) tag.paused = true;
  });
  vi.mocked(gtm_unpause_tag).mockImplementation(async (_alias, _ws, tagId) => {
    const tag = workspaceTags.find((t) => t.tagId === tagId);
    if (tag) tag.paused = false;
  });
});

describe('isApprovedForPublish', () => {
  it('solo aprueba lo que pasó QA y no tiene rechazo humano', () => {
    expect(isApprovedForPublish(null)).toBe(false);
    expect(isApprovedForPublish({ qaStatus: 'approved', rejectedAt: null } as never)).toBe(true);
    expect(isApprovedForPublish({ qaStatus: 'approved', rejectedAt: new Date() } as never)).toBe(false);
    expect(isApprovedForPublish({ qaStatus: 'in_review', rejectedAt: null } as never)).toBe(false);
    expect(isApprovedForPublish({ qaStatus: 'pending', rejectedAt: null } as never)).toBe(false);
  });
});

describe('computePublishSplit', () => {
  it('split de un workspace realista: aprobados a publicar, no aprobados a pausar, ya-pausados aparte', async () => {
    workspaceTags = [
      { tagId: 'tag-aprobado', name: '[Agent] GA4 - purchase' },
      { tagId: 'tag-revision', name: '[Agent] GA4 - click_banner' },
      { tagId: 'tag-pendiente', name: '[Agent] GA4 - generate_lead' },
      { tagId: 'tag-rechazado', name: '[Agent] GA4 - view_item' },
      { tagId: 'tag-ya-pausado', name: '[Agent] GA4 - campaign', paused: true },
    ];
    for (const tag of workspaceTags) await recordAgentEntity(ALIAS, 'tag', tag.tagId);

    const approved = await registerTagForQa('tag-aprobado', 'purchase');
    await updatePendingItemQaResult(approved, 'approved', { passed: true });

    await registerTagForQa('tag-revision', 'click_banner');
    await registerTagForQa('tag-pendiente', 'generate_lead');
    const rejected = await registerTagForQa('tag-rechazado', 'view_item');
    await updatePendingItemQaResult(rejected, 'approved', { passed: true });
    await markRejected(rejected); // POST /reject sin tocar qaStatus

    const split = await computePublishSplit(ALIAS, WORKSPACE_ID);

    expect(split.toPublish.map((e) => e.tagId).sort()).toEqual(['tag-aprobado', 'tag-ya-pausado'].sort());
    expect(split.toPause.map((e) => e.tagId).sort()).toEqual(['tag-pendiente', 'tag-rechazado', 'tag-revision'].sort());
    expect(split.pausedTagIds).toEqual(['tag-ya-pausado']);
  });

  it('un tag gestionado sin pending item se considera publicable (legado/adoptado no se pausa en silencio)', async () => {
    workspaceTags = [{ tagId: 'tag-legado', name: '[Agent] GA4 - passthrough' }];
    await recordAgentEntity(ALIAS, 'tag', 'tag-legado');

    const split = await computePublishSplit(ALIAS, WORKSPACE_ID);

    expect(split.toPublish.map((e) => e.tagId)).toEqual(['tag-legado']);
    expect(split.toPause).toHaveLength(0);
  });

  it('un approved con rejectedAt cargado cuenta como no publicable', async () => {
    workspaceTags = [{ tagId: 'tag-problema', name: '[Agent] GA4 - conflicto' }];
    await recordAgentEntity(ALIAS, 'tag', 'tag-problema');
    const item = await registerTagForQa('tag-problema', 'conflicto');
    await updatePendingItemQaResult(item, 'approved', { passed: true });
    await markRejected(item);

    const split = await computePublishSplit(ALIAS, WORKSPACE_ID);
    expect(split.toPause.map((e) => e.tagId)).toEqual(['tag-problema']);
  });

  it('con selección por checkbox: un approved sin marcar se pausa, el marcado publica', async () => {
    workspaceTags = [
      { tagId: 'tag-sel', name: '[Agent] GA4 - marcado' },
      { tagId: 'tag-nosel', name: '[Agent] GA4 - sin_marcar' },
    ];
    for (const tag of workspaceTags) await recordAgentEntity(ALIAS, 'tag', tag.tagId);
    for (const tag of workspaceTags) {
      const item = await registerTagForQa(tag.tagId, 'ev');
      await updatePendingItemQaResult(item, 'approved', { passed: true });
    }
    // selectedTagIds = ids de GTM resueltos desde los itemIds marcados del body
    // (el route resuelve pending_items.id -> entityId; acá se prueba la regla).
    const split = await computePublishSplit(ALIAS, WORKSPACE_ID, {
      selectedTagIds: new Set(['tag-sel']),
    });

    expect(split.toPublish.map((e) => e.tagId)).toEqual(['tag-sel']);
    expect(split.toPause.map((e) => e.tagId)).toEqual(['tag-nosel']);
  });

  it('con selección: un tag gestionado sin pending item que cambió y no se marcó se pausa; el que ya está en vivo sin cambios queda', async () => {
    workspaceTags = [
      { tagId: 'tag-marcado', name: '[Agent] GA4 - marcado' },
      { tagId: 'tag-legado-nuevo', name: '[Agent] GA4 - legado_nuevo' },
      { tagId: 'tag-legado-en-vivo', name: '[Agent] GA4 - legado_en_vivo' },
    ];
    for (const tag of workspaceTags) await recordAgentEntity(ALIAS, 'tag', tag.tagId);
    const item = await registerTagForQa('tag-marcado', 'ev');
    await updatePendingItemQaResult(item, 'approved', { passed: true });
    liveTags = [{ tagId: 'tag-legado-en-vivo', name: '[Agent] GA4 - legado_en_vivo' }];

    const split = await computePublishSplit(ALIAS, WORKSPACE_ID, { selectedTagIds: new Set(['tag-marcado']) });

    expect(split.toPublish.map((e) => e.tagId).sort()).toEqual(['tag-legado-en-vivo', 'tag-marcado']);
    expect(split.toPause.map((e) => e.tagId)).toEqual(['tag-legado-nuevo']);
    expect(split.unselectable).toEqual([]);
  });

  it('con selección: un tag que GTM Tracking Agent no gestiona y cambió se informa como no seleccionable; sin selección no se mira', async () => {
    workspaceTags = [
      { tagId: 'tag-marcado', name: '[Agent] GA4 - marcado' },
      { tagId: 'tag-ajeno-nuevo', name: 'Hotjar' },
      { tagId: 'tag-ajeno-pausado', name: 'Pixel viejo', paused: true },
      { tagId: 'tag-ajeno-igual', name: 'Clarity' },
    ];
    await recordAgentEntity(ALIAS, 'tag', 'tag-marcado');
    const item = await registerTagForQa('tag-marcado', 'ev');
    await updatePendingItemQaResult(item, 'approved', { passed: true });
    liveTags = [{ tagId: 'tag-ajeno-igual', name: 'Clarity' }];

    const withSelection = await computePublishSplit(ALIAS, WORKSPACE_ID, { selectedTagIds: new Set(['tag-marcado']) });
    expect(withSelection.unselectable.map((e) => e.tagId)).toEqual(['tag-ajeno-nuevo']);

    const withoutSelection = await computePublishSplit(ALIAS, WORKSPACE_ID);
    expect(withoutSelection.unselectable).toEqual([]);
  });

  it('con selección, si la versión publicada no se puede leer falla en vez de pausar a ciegas', async () => {
    workspaceTags = [{ tagId: 'tag-le-a', name: '[Agent] GA4 - a' }];
    await recordAgentEntity(ALIAS, 'tag', 'tag-le-a');
    await registerTagForQa('tag-le-a', 'a');
    vi.mocked(getGtmClientForCredential).mockReturnValue({
      listTags: vi.fn(async () => workspaceTags.map(tagOf)),
      getLiveVersion: vi.fn(async () => {
        throw new AppError('GTM_API_ERROR', 'caído');
      }),
    } as never);

    await expect(computePublishSplit(ALIAS, WORKSPACE_ID, { selectedTagIds: new Set(['tag-le-a']) })).rejects.toThrow('caído');
  });

  it('con selección, un contenedor sin versión publicada trata todo como nuevo', async () => {
    workspaceTags = [
      { tagId: 'tag-nv-a', name: '[Agent] GA4 - a' },
      { tagId: 'tag-nv-b', name: '[Agent] GA4 - b' },
    ];
    for (const tag of workspaceTags) {
      await recordAgentEntity(ALIAS, 'tag', tag.tagId);
      const item = await registerTagForQa(tag.tagId, 'ev');
      await updatePendingItemQaResult(item, 'approved', { passed: true });
    }
    vi.mocked(getGtmClientForCredential).mockReturnValue({
      listTags: vi.fn(async () => workspaceTags.map(tagOf)),
      getLiveVersion: vi.fn(async () => {
        throw new AppError('GTM_NOT_FOUND', 'sin versión');
      }),
    } as never);

    const split = await computePublishSplit(ALIAS, WORKSPACE_ID, { selectedTagIds: new Set(['tag-nv-a']) });
    expect(split.toPublish.map((e) => e.tagId)).toEqual(['tag-nv-a']);
    expect(split.toPause.map((e) => e.tagId)).toEqual(['tag-nv-b']);
  });

  it('con selección: un aprobado seleccionado publicado, los no aprobados siguen a pausar y el legado sin cambios en vivo queda', async () => {
    workspaceTags = [
      { tagId: 'tag-aprobado-sel', name: '[Agent] GA4 - ok' },
      { tagId: 'tag-noaprobado', name: '[Agent] GA4 - pendiente' },
      { tagId: 'tag-legado', name: '[Agent] GA4 - passthrough' },
    ];
    for (const tag of workspaceTags) await recordAgentEntity(ALIAS, 'tag', tag.tagId);
    const approved = await registerTagForQa('tag-aprobado-sel', 'ok');
    await updatePendingItemQaResult(approved, 'approved', { passed: true });
    await registerTagForQa('tag-noaprobado', 'pendiente');
    liveTags = [{ tagId: 'tag-legado', name: '[Agent] GA4 - passthrough' }];

    const split = await computePublishSplit(ALIAS, WORKSPACE_ID, {
      selectedTagIds: new Set(['tag-aprobado-sel']),
    });

    expect(split.toPublish.map((e) => e.tagId).sort()).toEqual(['tag-aprobado-sel', 'tag-legado'].sort());
    expect(split.toPause.map((e) => e.tagId)).toEqual(['tag-noaprobado']);
  });

  it('con selección: lo que ya está publicado y sin cambios no se pausa', async () => {
    workspaceTags = [
      { tagId: 'tag-nuevo-sel', name: '[Agent] GA4 - nuevo' },
      { tagId: 'tag-en-vivo', name: '[Agent] GA4 - en_vivo' },
      { tagId: 'tag-editado', name: '[Agent] GA4 - editado' },
    ];
    for (const tag of workspaceTags) {
      await recordAgentEntity(ALIAS, 'tag', tag.tagId);
      const item = await registerTagForQa(tag.tagId, 'ev');
      await updatePendingItemQaResult(item, 'approved', { passed: true });
    }
    liveTags = [
      { tagId: 'tag-en-vivo', name: '[Agent] GA4 - en_vivo' },
      { tagId: 'tag-editado', name: '[Agent] GA4 - nombre_anterior' },
    ];

    const split = await computePublishSplit(ALIAS, WORKSPACE_ID, { selectedTagIds: new Set(['tag-nuevo-sel']) });

    expect(split.toPublish.map((e) => e.tagId).sort()).toEqual(['tag-en-vivo', 'tag-nuevo-sel']);
    expect(split.toPause.map((e) => e.tagId)).toEqual(['tag-editado']);
  });

  it('selección vacía (sin checkbox marcado) equivale a publicar todo', async () => {
    workspaceTags = [{ tagId: 'tag-aprobado', name: '[Agent] GA4 - ok' }];
    await recordAgentEntity(ALIAS, 'tag', 'tag-aprobado');
    const item = await registerTagForQa('tag-aprobado', 'ok');
    await updatePendingItemQaResult(item, 'approved', { passed: true });

    const split = await computePublishSplit(ALIAS, WORKSPACE_ID, { selectedTagIds: new Set() });

    expect(split.toPublish.map((e) => e.tagId)).toEqual(['tag-aprobado']);
    expect(split.toPause).toHaveLength(0);
  });
});

describe('syncPauseState', () => {
  it('pausa el tag no aprobado y aún activo con AUTO_PAUSE_REASON', async () => {
    workspaceTags = [{ tagId: 'tag-nuevo', name: '[Agent] GA4 - sin_pasar' }];
    await recordAgentEntity(ALIAS, 'tag', 'tag-nuevo');
    await registerTagForQa('tag-nuevo', 'sin_pasar');

    await syncPauseState(ALIAS, WORKSPACE_ID);

    expect(gtm_pause_tag).toHaveBeenCalledWith(ALIAS, WORKSPACE_ID, 'tag-nuevo', AUTO_PAUSE_REASON);
    expect(gtm_unpause_tag).not.toHaveBeenCalled();
  });

  it('no re-pausa (ni sobreescribe la razón de) un tag que ya está pausado por un humano', async () => {
    workspaceTags = [{ tagId: 'tag-humano', name: '[Agent] GA4 - parado', paused: true }];
    await recordAgentEntity(ALIAS, 'tag', 'tag-humano');
    await setPauseReason(ALIAS, 'tag-humano', 'Lo pausó un humano, no tocar');
    await registerTagForQa('tag-humano', 'parado');

    await syncPauseState(ALIAS, WORKSPACE_ID);

    expect(gtm_pause_tag).not.toHaveBeenCalled();
    expect(gtm_unpause_tag).not.toHaveBeenCalled();
  });

  it('des-pausa lo que tenía la razón automática y QA ya aprobó; respeta la pausa humana con QA aprobado', async () => {
    workspaceTags = [
      { tagId: 'tag-auto', name: '[Agent] GA4 - recuperado', paused: true },
      { tagId: 'tag-humano-aprobado', name: '[Agent] GA4 - sigue_parado', paused: true },
    ];
    for (const tag of workspaceTags) {
      await recordAgentEntity(ALIAS, 'tag', tag.tagId);
      const item = await registerTagForQa(tag.tagId, 'ev');
      await updatePendingItemQaResult(item, 'approved', { passed: true });
    }
    await setPauseReason(ALIAS, 'tag-auto', AUTO_PAUSE_REASON);
    await setPauseReason(ALIAS, 'tag-humano-aprobado', 'Decisión del equipo: se queda pausado');

    await syncPauseState(ALIAS, WORKSPACE_ID);

    expect(gtm_unpause_tag).toHaveBeenCalledTimes(1);
    expect(gtm_unpause_tag).toHaveBeenCalledWith(ALIAS, WORKSPACE_ID, 'tag-auto');
    expect(gtm_pause_tag).not.toHaveBeenCalled();
  });

  it('idempotente: un segundo sync con el mismo estado no vuelve a llamar a GTM', async () => {
    workspaceTags = [{ tagId: 'tag-nuevo', name: '[Agent] GA4 - sin_pasar' }];
    await recordAgentEntity(ALIAS, 'tag', 'tag-nuevo');
    await registerTagForQa('tag-nuevo', 'sin_pasar');

    await syncPauseState(ALIAS, WORKSPACE_ID);
    vi.clearAllMocks();
    await syncPauseState(ALIAS, WORKSPACE_ID);

    expect(gtm_pause_tag).not.toHaveBeenCalled();
  });

  it('con selección pausa lo no marcado, incluido un tag gestionado sin pending item', async () => {
    workspaceTags = [
      { tagId: 'tag-marcado', name: '[Agent] GA4 - marcado' },
      { tagId: 'tag-legado', name: '[Agent] GA4 - legado' },
    ];
    for (const tag of workspaceTags) await recordAgentEntity(ALIAS, 'tag', tag.tagId);
    const item = await registerTagForQa('tag-marcado', 'ev');
    await updatePendingItemQaResult(item, 'approved', { passed: true });

    await syncPauseState(ALIAS, WORKSPACE_ID, { selectedTagIds: new Set(['tag-marcado']) });

    expect(gtm_pause_tag).toHaveBeenCalledTimes(1);
    expect(gtm_pause_tag).toHaveBeenCalledWith(ALIAS, WORKSPACE_ID, 'tag-legado', AUTO_PAUSE_REASON);
  });

  it('falla cerrado sin tocar nada si hay un tag ajeno cambiado y activo en una publicación parcial', async () => {
    workspaceTags = [
      { tagId: 'tag-marcado', name: '[Agent] GA4 - marcado' },
      { tagId: 'tag-otro', name: '[Agent] GA4 - otro' },
      { tagId: 'tag-ajeno', name: 'Hotjar' },
    ];
    await recordAgentEntity(ALIAS, 'tag', 'tag-marcado');
    await recordAgentEntity(ALIAS, 'tag', 'tag-otro');
    const item = await registerTagForQa('tag-marcado', 'ev');
    await updatePendingItemQaResult(item, 'approved', { passed: true });
    await registerTagForQa('tag-otro', 'otro');

    await expect(syncPauseState(ALIAS, WORKSPACE_ID, { selectedTagIds: new Set(['tag-marcado']) })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      message: expect.stringContaining('Hotjar'),
    });
    expect(gtm_pause_tag).not.toHaveBeenCalled();
    expect(gtm_unpause_tag).not.toHaveBeenCalled();
  });

  it('si una pausa falla, se propaga el error (no se crea una versión con el pausado a medias)', async () => {
    workspaceTags = [
      { tagId: 'tag-pf-a', name: '[Agent] GA4 - a' },
      { tagId: 'tag-pf-b', name: '[Agent] GA4 - b' },
    ];
    for (const tag of workspaceTags) {
      await recordAgentEntity(ALIAS, 'tag', tag.tagId);
      await registerTagForQa(tag.tagId, 'ev');
    }
    vi.mocked(gtm_pause_tag).mockImplementationOnce(async () => {
      throw new AppError('GTM_API_ERROR', 'falló la pausa');
    });

    await expect(syncPauseState(ALIAS, WORKSPACE_ID)).rejects.toThrow('falló la pausa');
    expect(gtm_pause_tag).toHaveBeenCalledTimes(2);
  });

  it('sin tags no hace nada (mismo shape que el backend)', async () => {
    await expect(syncPauseState(ALIAS, WORKSPACE_ID)).resolves.toMatchObject({ toPublish: [], toPause: [] });
    expect(gtm_pause_tag).not.toHaveBeenCalled();
  });
});
