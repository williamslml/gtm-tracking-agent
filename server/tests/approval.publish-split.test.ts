/** Qué queda activo y qué en espera al preparar una versión. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyPublishSplit,
  assertSplitIsSafe,
  AUTO_PAUSE_REASON,
  computePublishSplit,
  isApprovedForPublish,
  isSdkApproved,
} from '../src/approval/publish-split.js';
import { sdkRelease } from '../src/config/sdk-release.js';
import { getPauseReasons, recordAgentEntity } from '../src/gtm/attribution.js';
import { readWorkspace } from '../src/approval/workspace-snapshot.js';
import { getGtmClient, getProperty, setSdkCheck } from '../src/gtm/client.js';
import { gtm_pause_tag } from '../src/mcp/tools/gtm-write.tools.js';
import { markPendingItemsRejected } from '../src/approval/rejections.js';
import { fakeGtm, registerTestProperty, type FakeContainer } from './helpers/fake-gtm.js';
import { addEvent, ALIAS, constant, customEvent, fingerprintOf, passQa } from './helpers/release.js';

vi.mock('../src/stape/gateway.js', async () => (await import('./helpers/fake-gtm.js')).gatewayMock());

let container: FakeContainer;
beforeEach(async () => {
  fakeGtm.reset();
  container = await registerTestProperty(ALIAS);
});

const workspaceId = () => container.workspace().workspaceId;
const split = (selected?: string[]) =>
  computePublishSplit(ALIAS, workspaceId(), selected && { selectedTagIds: new Set(selected) });
const held = async (selected?: string[]) =>
  Object.fromEntries((await split(selected)).toPause.map((entry) => [entry.tagId, entry.reason]));
const ids = (entries: Array<{ tagId: string }>) => entries.map((entry) => entry.tagId).sort();
const tag = (tagId: string) => container.workspace().tag.find((item) => item.tagId === tagId)!;

describe('isApprovedForPublish', () => {
  const item = { qaStatus: 'approved', rejectedAt: null, approvedFingerprint: 'a' } as never;
  it('exige QA aprobado, sin rechazo, y de esta misma configuración', () => {
    expect(isApprovedForPublish(item, 'a')).toBe(true);
    expect(isApprovedForPublish(item, 'b')).toBe(false);
    expect(isApprovedForPublish(item, null)).toBe(false);
    expect(isApprovedForPublish(null, 'a')).toBe(false);
    expect(
      isApprovedForPublish({ qaStatus: 'approved', rejectedAt: null, approvedFingerprint: null } as never, null)
    ).toBe(false);
    expect(
      isApprovedForPublish({ qaStatus: 'approved', rejectedAt: '2026-01-01', approvedFingerprint: 'a' } as never, 'a')
    ).toBe(false);
    for (const qaStatus of ['pending', 'in_review', 'paused', 'manual_required']) {
      expect(isApprovedForPublish({ qaStatus, rejectedAt: null, approvedFingerprint: 'a' } as never, 'a')).toBe(false);
    }
  });
});

describe('separación', () => {
  it('pasa lo aprobado; lo pendiente, lo rechazado y lo que nunca se probó esperan', async () => {
    const ok = await addEvent(container, 'compra', { qa: true });
    const pending = await addEvent(container, 'registro');
    const rejected = await addEvent(container, 'contacto', { qa: true });
    await markPendingItemsRejected({ propertyAlias: ALIAS, workspaceId: workspaceId(), itemIds: [rejected.itemId] });
    const untested = container.addTag({ name: 'GA4 otro', type: 'gaawe' });
    await recordAgentEntity(ALIAS, 'tag', untested.tagId!);
    const result = await split();
    expect(ids(result.toPublish)).toEqual([ok.tagId]);
    expect(await held()).toEqual({
      [pending.tagId]: 'qa-pending',
      [rejected.tagId]: 'rejected',
      [untested.tagId!]: 'never-tested',
    });
  });

  it('un pendiente nuevo sobre un tag aprobado lo deja en espera', async () => {
    const { tagId } = await addEvent(container, 'compra', { qa: true });
    const { registerItem } = await import('./helpers/release.js');
    await registerItem(container, tagId);
    expect(await held()).toEqual({ [tagId]: 'qa-pending' });
  });

  it('el QA de otra entidad con el mismo ID no cuenta', async () => {
    const { registerPendingItem, updatePendingItemQaResult } = await import('../src/gtm/pending-items.js');
    const untested = container.addTag({ name: 'GA4 otro', type: 'gaawe' });
    await recordAgentEntity(ALIAS, 'tag', untested.tagId!);
    const { id } = await registerPendingItem(
      ALIAS,
      workspaceId(),
      { entityType: 'trigger', entityId: untested.tagId!, entityName: 'x' },
      {} as never
    );
    await updatePendingItemQaResult(id, 'approved', {}, fingerprintOf(container, untested.tagId!));
    expect(await held()).toEqual({ [untested.tagId!]: 'never-tested' });
  });

  it('un trigger gestionado con el mismo ID no vuelve gestionado a un tag ajeno', async () => {
    const foreign = container.addTag({ name: 'Ajena', type: 'html' });
    await recordAgentEntity(ALIAS, 'trigger', foreign.tagId!);
    expect(await split()).toMatchObject({ toPublish: [], toPause: [] });
  });
});

describe('tags en secuencia', () => {
  /** «compra» aprobado, que activa antes a «previo». */
  async function sequence(previous: { qa?: boolean } = {}) {
    const before = await addEvent(container, 'previo', { qa: true, ...previous });
    const main = await addEvent(container, 'compra', {
      tag: { setupTag: [{ tagName: 'GA4 previo', stopOnSetupFailure: true }] },
      qa: true,
    });
    return { before, main };
  }

  it('con toda la secuencia aprobada pasa', async () => {
    await sequence();
    expect(await held()).toEqual({});
  });

  it('si un tag de la secuencia queda en pausa, el evento espera; también a través de otro', async () => {
    const { before, main } = await sequence({ qa: false });
    const last = await addEvent(container, 'final', {
      tag: { teardownTag: [{ tagName: 'GA4 compra' }] },
      qa: true,
    });
    const other = await addEvent(container, 'otro', { qa: true });
    expect(await held()).toEqual({
      [before.tagId]: 'qa-pending',
      [main.tagId]: 'sequence-paused',
      [last.tagId]: 'sequence-paused',
    });
    expect(ids((await split()).toPublish)).toEqual([other.tagId]);
  });

  it('un tag ajeno en pausa también cuenta, y al reactivarlo el evento pasa sin repetir la prueba', async () => {
    const foreign = container.addTag({ name: 'Ajeno', type: 'html', paused: true });
    const main = await addEvent(container, 'compra', { tag: { setupTag: [{ tagName: 'Ajeno' }] }, qa: true });
    expect(await held()).toEqual({ [main.tagId]: 'sequence-paused' });
    tag(foreign.tagId!).paused = false;
    expect(await held()).toEqual({});
  });

  it('dos tags que se nombran entre sí no se quedan dando vueltas', async () => {
    const { before, main } = await sequence();
    tag(before.tagId).setupTag = [{ tagName: 'GA4 compra' }];
    await passQa(container, before.tagId);
    await passQa(container, main.tagId);
    expect(await held()).toEqual({});
    tag(main.tagId).paused = true;
    expect(await held()).toEqual({ [main.tagId]: 'paused-by-person', [before.tagId]: 'sequence-paused' });
  });

  it('lo que ya está publicado así no se apaga', async () => {
    container.addTag({ name: 'Ajeno', type: 'html', paused: true });
    await addEvent(container, 'compra', { tag: { setupTag: [{ tagName: 'Ajeno' }] } });
    container.publishWorkspace();
    expect(await held()).toEqual({});
  });
});

it('una plantilla que solo usa una variable también se lee: la prueba vale igual en el workspace', async () => {
  container.addGalleryTemplate({ owner: 'x', repository: 'y', galleryTemplateId: 'AB12', templateData: 'código' });
  const workspace = await readWorkspace(getGtmClient(), await getProperty(ALIAS), workspaceId());
  expect(workspace.templates).toEqual([]);
  container.addVariable({ name: 'Con plantilla', type: 'cvt_AB12' });
  const again = await readWorkspace(getGtmClient(), await getProperty(ALIAS), workspaceId());
  expect(again.templates).toMatchObject([{ templateData: 'código' }]);
});

describe('lo que cambió después de aprobarse vuelve a esperar', () => {
  let event: Awaited<ReturnType<typeof addEvent>>;
  let groupId: string;
  let memberId: string;
  beforeEach(async () => {
    container.addVariable(constant('Moneda', 'PEN'));
    container.addVariable({
      name: 'Con "comillas"',
      type: 'v',
      parameter: [{ type: 'template', key: 'name', value: '{{Clave}}' }],
    });
    container.addVariable(constant('Clave', 'total'));
    const member = container.addTrigger({
      name: 'Miembro',
      type: 'timer',
      interval: { type: 'template', value: '1000' },
    });
    memberId = member.triggerId!;
    const group = container.addTrigger({
      name: 'Grupo',
      type: 'triggerGroup',
      parameter: [{ type: 'list', key: 'triggerIds', list: [{ type: 'triggerReference', value: memberId }] }],
    });
    groupId = group.triggerId!;
    event = await addEvent(container, 'compra', {
      parameters: { currency: '{{Moneda}}', value: '{{Con "comillas"}}' },
    });
    tag(event.tagId).blockingTriggerId = [groupId];
    await passQa(container, event.tagId);
    expect(await held()).toEqual({});
  });
  const trigger = (id: string) => container.workspace().trigger.find((item) => item.triggerId === id)!;
  const variable = (name: string) => container.workspace().variable.find((item) => item.name === name)!;

  it.each<[string, () => void]>([
    ['un parámetro', () => void (tag(event.tagId).parameter![0]!.value = 'compra_2')],
    ['el trigger asignado', () => void (tag(event.tagId).firingTriggerId = ['2147479553'])],
    [
      'una condición del trigger',
      () => void (trigger(event.triggerId).customEventFilter![0]!.parameter![1]!.value = 'otro'),
    ],
    ['el trigger se borró', () => void container.workspace().trigger.splice(0, 99)],
    ['un trigger dentro de un grupo', () => void (trigger(memberId).interval = { type: 'template', value: '1' })],
    ['una variable', () => void (variable('Moneda').parameter![0]!.value = 'USD')],
    ['una variable usada por otra', () => void (variable('Clave').parameter![0]!.value = 'email')],
    ['una variable que se borró', () => void container.workspace().variable.splice(0, 1)],
    ['la programación', () => void (tag(event.tagId).scheduleEndMs = '1')],
    ['el consentimiento', () => void (tag(event.tagId).consentSettings = { consentStatus: 'notNeeded' })],
    ['la secuencia', () => void (tag(event.tagId).setupTag = [{ tagName: 'Otra' }])],
  ])('%s', async (_case, change) => {
    change();
    expect(await held()).toEqual({ [event.tagId]: 'qa-outdated' });
  });

  it('un cambio de nombre o de carpeta no invalida la prueba', async () => {
    Object.assign(tag(event.tagId), { name: 'Otro nombre', parentFolderId: '9', fingerprint: 'x', notes: 'nota' });
    trigger(event.triggerId).name = 'Otro trigger';
    expect(await held()).toEqual({});
  });
});

describe('lo ya publicado', () => {
  it('sin cambios sigue activo aunque el QA no conste', async () => {
    const live = container.addTag({ name: 'GA4 viejo', type: 'gaawe' });
    await recordAgentEntity(ALIAS, 'tag', live.tagId!);
    container.publishWorkspace();
    expect(ids((await split()).toPublish)).toEqual([live.tagId]);
  });

  it('cambiado y sin probar: se niega a apagarlo, salvo que la persona lo acepte', async () => {
    const { tagId } = await addEvent(container, 'compra', { qa: true });
    container.publishWorkspace();
    tag(tagId).parameter![0]!.value = 'compra_2';
    const result = await split();
    expect(result.toPause).toEqual([{ tagId, entityName: 'GA4 compra', reason: 'qa-outdated', isLive: true }]);
    expect(() => assertSplitIsSafe(result)).toThrow(/dejaría de medir.*GA4 compra/);
    expect(() => assertSplitIsSafe(result, { allowPausingLive: true })).not.toThrow();
  });

  it('pausar o borrar algo publicado también se frena hasta que la persona lo acepte', async () => {
    const paused = await addEvent(container, 'compra', { qa: true });
    const removed = await addEvent(container, 'registro', { qa: true });
    container.publishWorkspace();
    await gtm_pause_tag(ALIAS, workspaceId(), paused.tagId, 'La campaña terminó');
    container.workspace().tag = container.workspace().tag.filter((item) => item.tagId !== removed.tagId);
    const result = await split();
    expect(() => assertSplitIsSafe(result)).toThrow(/dejaría de medir.*GA4 compra.*GA4 registro/);
    expect(() => assertSplitIsSafe(result, { allowPausingLive: true })).not.toThrow();
  });

  it('una pausa automática de un intento anterior no vale como permiso para apagarlo', async () => {
    const { tagId } = await addEvent(container, 'compra', { qa: true });
    container.publishWorkspace();
    tag(tagId).parameter![0]!.value = 'compra_2';
    await applyPublishSplit(ALIAS, workspaceId(), await split());
    expect(tag(tagId).paused).toBe(true);
    const again = await split();
    expect(() => assertSplitIsSafe(again)).toThrow(/dejaría de medir/);
  });

  it('publicado en pausa y activado sin probar no pasa por «sin cambios»', async () => {
    const { tagId } = await addEvent(container, 'compra');
    tag(tagId).paused = true;
    container.publishWorkspace();
    tag(tagId).paused = false;
    expect(await held()).toEqual({ [tagId]: 'qa-pending' });
  });

  it('si no se puede leer lo publicado, falla en vez de suponer', async () => {
    await addEvent(container, 'compra', { qa: true });
    fakeGtm.fail('gtm_version_read.live', '500 error', 5);
    await expect(split()).rejects.toMatchObject({ code: 'GTM_API_ERROR' });
  });
});

describe('selección', () => {
  it('lo no elegido espera aunque esté aprobado; elegir algo sin QA no lo aprueba', async () => {
    const chosen = await addEvent(container, 'compra', { qa: true });
    const other = await addEvent(container, 'registro', { qa: true });
    const untested = await addEvent(container, 'contacto');
    expect(await held([chosen.tagId, untested.tagId])).toEqual({
      [other.tagId]: 'not-selected',
      [untested.tagId]: 'qa-pending',
    });
  });

  it('lo publicado sin cambios queda; lo publicado y cambiado, aunque sea solo el nombre, espera', async () => {
    const same = await addEvent(container, 'compra', { qa: true });
    const renamed = await addEvent(container, 'registro', { qa: true });
    container.publishWorkspace();
    const chosen = await addEvent(container, 'contacto', { qa: true });
    tag(renamed.tagId).name = 'Otro';
    const result = await split([chosen.tagId]);
    expect(ids(result.toPublish)).toEqual([same.tagId, chosen.tagId].sort());
    expect(result.toPause).toMatchObject([{ tagId: renamed.tagId, reason: 'not-selected', isLive: true }]);
  });

  it('se niega si hay un tag ajeno activo que cambió', async () => {
    container.addTag({ name: 'Ajena igual', type: 'img' });
    container.publishWorkspace();
    const chosen = await addEvent(container, 'compra', { qa: true });
    container.addTag({ name: 'Ajena nueva', type: 'html' });
    container.addTag({ name: 'Ajena en pausa', type: 'html', paused: true });
    const result = await split([chosen.tagId]);
    expect(result.unselectable.map((entry) => entry.entityName)).toEqual(['Ajena nueva']);
    expect(() => assertSplitIsSafe(result, { allowPausingLive: true })).toThrow(/Ajena nueva/);
    expect((await split()).unselectable).toEqual([]);
  });
});

describe('pausas', () => {
  it('pausa lo que espera, y lo activa cuando se aprueba', async () => {
    const { tagId } = await addEvent(container, 'compra');
    await applyPublishSplit(ALIAS, workspaceId(), await split());
    expect(tag(tagId).paused).toBe(true);
    expect(await getPauseReasons(ALIAS, [tagId])).toEqual({ [tagId]: AUTO_PAUSE_REASON });

    const writes = fakeGtm.writes().length;
    await applyPublishSplit(ALIAS, workspaceId(), await split());
    expect(fakeGtm.writes()).toHaveLength(writes);

    await passQa(container, tagId);
    await applyPublishSplit(ALIAS, workspaceId(), await split());
    expect(tag(tagId).paused).toBeFalsy();
  });

  it.each(['desde el plugin', 'en la web de GTM'])(
    'no deshace la pausa que puso una persona %s, ni la presenta como lista',
    async (where) => {
      const { tagId } = await addEvent(container, 'compra', { qa: true });
      if (where === 'desde el plugin') await gtm_pause_tag(ALIAS, workspaceId(), tagId, 'La campaña terminó');
      else tag(tagId).paused = true;
      const result = await split();
      expect(result.toPublish).toEqual([]);
      expect(result.toPause).toMatchObject([{ tagId, reason: 'paused-by-person' }]);
      expect(() => assertSplitIsSafe(result)).not.toThrow();
      await applyPublishSplit(ALIAS, workspaceId(), result);
      expect(tag(tagId).paused).toBe(true);
    }
  );

  it('si una pausa falla, se propaga el error', async () => {
    await addEvent(container, 'compra');
    await addEvent(container, 'registro');
    const result = await split();
    fakeGtm.fail('gtm_tag_write.update', '403 Forbidden');
    await expect(applyPublishSplit(ALIAS, workspaceId(), result)).rejects.toMatchObject({
      code: 'GTM_PERMISSION_DENIED',
    });
  });
});

describe('tag del SDK', () => {
  const html = '<script>window.__trackingSdkDispatcher</script>';
  const add = async () => {
    const trigger = container.addTrigger({ name: 'Inicio', type: 'init' });
    const sdk = container.addTag({
      name: 'SDK de Tracking',
      type: 'html',
      parameter: [{ type: 'template', key: 'html', value: html }],
      firingTriggerId: [trigger.triggerId!],
    });
    await recordAgentEntity(ALIAS, 'tag', sdk.tagId!);
    return sdk.tagId!;
  };
  const check = (tagId: string, overrides = {}) =>
    setSdkCheck(ALIAS, {
      passed: true,
      sdkVersion: sdkRelease().version,
      tagFingerprint: fingerprintOf(container, tagId),
      checkedAt: '',
      detail: '',
      ...overrides,
    });

  it('no le sirve el QA de eventos: necesita su propia comprobación', async () => {
    const tagId = await add();
    await passQa(container, tagId);
    expect(await held()).toEqual({ [tagId]: 'sdk-unchecked' });
    check(tagId);
    expect(await held()).toEqual({});
  });

  it('la comprobación vale para esa versión y ese contenido', async () => {
    const tagId = await add();
    check(tagId, { passed: false });
    expect(await held()).toEqual({ [tagId]: 'sdk-unchecked' });
    check(tagId, { sdkVersion: '0.0.1' });
    expect(await held()).toEqual({ [tagId]: 'sdk-unchecked' });
    check(tagId);
    tag(tagId).parameter![0]!.value = `${html}<script>otra()</script>`;
    expect(await held()).toEqual({ [tagId]: 'sdk-unchecked' });
    expect(isSdkApproved(null, null)).toBe(false);
  });

  it('elegir un evento del SDK lleva también el SDK, si está comprobado', async () => {
    const tagId = await add();
    const { trigger: first } = container.workspace();
    const event = container.addTag({
      name: 'Evento',
      type: 'html',
      parameter: [
        {
          type: 'template',
          key: 'html',
          value: "<script>window.trackerQueue.push(function(){tracker.registerEvent({name:'cta'})})</script>",
        },
      ],
      firingTriggerId: [first[0]!.triggerId!],
    });
    await recordAgentEntity(ALIAS, 'tag', event.tagId!);
    await passQa(container, event.tagId!);
    const native = await addEvent(container, 'compra', { qa: true });
    expect(await held([event.tagId!])).toMatchObject({ [tagId]: 'sdk-unchecked' });
    check(tagId);
    expect(await held([event.tagId!])).toEqual({ [native.tagId]: 'not-selected' });
    expect(await held([native.tagId])).toMatchObject({ [tagId]: 'not-selected' });
  });

  it('un tag cualquiera con ese nombre no se salta la prueba', async () => {
    const trigger = container.addTrigger(customEvent('x'));
    const fake = container.addTag({
      name: 'Evento SDK de Tracking',
      type: 'html',
      parameter: [{ type: 'template', key: 'html', value: '<script>x()</script>' }],
      firingTriggerId: [trigger.triggerId!],
    });
    await recordAgentEntity(ALIAS, 'tag', fake.tagId!);
    expect(await held()).toEqual({ [fake.tagId!]: 'sdk-unchecked' });
  });
});
