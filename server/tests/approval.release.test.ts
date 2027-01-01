/** Preparar la versión, su historial y cómo volver atrás. Nada de esto publica. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { explainRollback, prepareRelease, releaseHistory, reviewRelease } from '../src/approval/release.js';
import { markPendingItemsRejected, recordRejection } from '../src/approval/rejections.js';
import { readState } from '../src/store/state.js';
import { ALL_KINDS, listChanges } from '../src/approval/changes.js';
import { gtm_create_tag, gtm_delete_tag, gtm_pause_tag } from '../src/mcp/tools/gtm.tools.js';
import { getProperty } from '../src/gtm/client.js';
import { getPendingItem } from '../src/gtm/pending-items.js';
import { gtm_delete_version } from '../src/mcp/tools/gtm-versions.tools.js';
import { propertyState, updateState } from '../src/store/state.js';
import { fakeGtm, registerTestProperty, type FakeContainer, type Version } from './helpers/fake-gtm.js';
import { addEvent, ALIAS, constant, customEvent, ga4Event } from './helpers/release.js';

vi.mock('../src/stape/gateway.js', async () => (await import('./helpers/fake-gtm.js')).gatewayMock());

let container: FakeContainer;
beforeEach(async () => {
  fakeGtm.reset();
  container = await registerTestProperty(ALIAS);
});
const prepare = (options: Partial<Parameters<typeof prepareRelease>[1]> = {}) =>
  prepareRelease(ALIAS, { name: 'Eventos de compra', ...options });
const tag = (tagId: string) => container.workspace().tag.find((item) => item.tagId === tagId)!;
const activeIn = (version: Version) => (version.tag ?? []).filter((item) => !item.paused).map((item) => item.tagId);

describe('preparar una versión', () => {
  it('crea la versión con lo aprobado activo y lo demás en pausa, y no publica', async () => {
    const ok = await addEvent(container, 'compra', { qa: true });
    const pending = await addEvent(container, 'registro');
    const release = await prepare();
    const version = container.version(release.containerVersionId)!;
    expect(activeIn(version)).toEqual([ok.tagId]);
    expect(version.tag).toHaveLength(2);
    expect(release).toMatchObject({
      name: 'Eventos de compra',
      containerPublicId: container.publicId,
      readyToPublish: [{ tagId: ok.tagId, evidence: expect.stringMatching(/^Pasó el QA el \d{4}-/) }],
      onHold: [{ tagId: pending.tagId, reason: 'Todavía no pasó el QA.', isLive: false }],
    });
    expect(release.link).toContain(`/versions/${release.containerVersionId}`);
    expect(release.warnings[0]).toMatch(/agent-qa-/);
    expect(container.liveVersionId).toBeNull();
    expect(fakeGtm.calls.some((call) => /publish|latest/i.test(call.action) && call.tool === 'gtm_version_write')).toBe(
      false
    );
    // GTM cambió el workspace: se sigue en el nuevo, con sus pendientes.
    expect((await getProperty(ALIAS)).activeWorkspaceId).toBe(container.workspace().workspaceId);
    expect((await getPendingItem(pending.itemId)).workspaceId).toBe(container.workspace().workspaceId);
  });

  it('lo que se borró con el plugin sale como quitado, no como un cambio ajeno', async () => {
    const { tagId } = await addEvent(container, 'compra', { qa: true });
    container.publishWorkspace();
    await gtm_delete_tag(ALIAS, container.workspace().workspaceId, tagId);
    const warnings = (await prepare({ allowPausingLive: true })).warnings.join(' ');
    expect(warnings).toContain('quita «GA4 compra»');
    expect(warnings).not.toContain('fuera del plugin');
  });

  it('con conflictos no toca nada', async () => {
    const { tagId } = await addEvent(container, 'compra', { qa: true });
    container.workspace().conflicts = [
      { entityInWorkspace: { tag: tag(tagId) }, entityInBaseVersion: { tag: { ...tag(tagId), name: 'Otro' } } },
    ];
    await expect(prepare()).rejects.toMatchObject({
      code: 'GTM_CONFLICT',
      message: expect.stringContaining('gtm_resolve_conflict'),
    });
    expect(container.versions).toEqual([]);
    expect(fakeGtm.writes()).toEqual(['gtm_workspace_write.sync']);
  });

  it('no apaga lo publicado sin permiso, y no deja nada cambiado', async () => {
    const { tagId } = await addEvent(container, 'compra', { qa: true });
    container.publishWorkspace();
    tag(tagId).parameter![0]!.value = 'otro';
    await expect(prepare()).rejects.toThrow(/dejaría de medir/);
    expect(tag(tagId).paused).toBeFalsy();
    expect(container.versions).toHaveLength(1);
    const release = await prepare({ allowPausingLive: true });
    expect(release.onHold).toMatchObject([{ tagId, isLive: true }]);
    expect(activeIn(container.version(release.containerVersionId)!)).toEqual([]);
  });

  it('lo que cambia entre la revisión y la creación descarta la versión', async () => {
    const { tagId } = await addEvent(container, 'compra', { qa: true });
    const create = container.createVersion.bind(container);
    vi.spyOn(container, 'createVersion').mockImplementation((...args) => {
      tag(tagId).parameter![0]!.value = 'cambiado_en_el_ultimo_momento';
      return create(...args);
    });
    await expect(prepare()).rejects.toThrow(/Cambió después de pasar el QA.*se descartó/s);
    expect(container.versions).toEqual([]);
    expect(propertyState(ALIAS).preparedVersions).toEqual([]);
  });

  it('un tag que alguien reactivó mientras se creaba también descarta la versión', async () => {
    const { tagId } = await addEvent(container, 'compra');
    const create = container.createVersion.bind(container);
    vi.spyOn(container, 'createVersion').mockImplementation((...args) => {
      tag(tagId).paused = false;
      return create(...args);
    });
    await expect(prepare()).rejects.toThrow(/Todavía no pasó el QA/);
    expect(container.versions).toEqual([]);
  });

  it('un tag de la secuencia que alguien pausó mientras se creaba también la descarta', async () => {
    const setupTag = container.addTag({ name: 'Previo', type: 'html' });
    await addEvent(container, 'compra', { tag: { setupTag: [{ tagName: 'Previo' }] }, qa: true });
    const create = container.createVersion.bind(container);
    vi.spyOn(container, 'createVersion').mockImplementation((...args) => {
      tag(setupTag.tagId!).paused = true;
      return create(...args);
    });
    await expect(prepare()).rejects.toThrow(/en secuencia con otro tag que queda en pausa/);
    expect(container.versions).toEqual([]);
  });

  it('si no puede borrar la versión insegura, lo dice en vez de afirmar que la descartó', async () => {
    const { tagId } = await addEvent(container, 'compra', { qa: true });
    const create = container.createVersion.bind(container);
    vi.spyOn(container, 'createVersion').mockImplementation((...args) => {
      tag(tagId).parameter![0]!.value = 'otro';
      return create(...args);
    });
    fakeGtm.fail('gtm_version_write.remove', '403 Forbidden');
    const error = await prepare().catch((reason: Error) => reason);
    expect((error as Error).message).toMatch(/No se pudo borrar la versión 1, «Eventos de compra»: no la publiques/);
    expect((error as Error).message).not.toMatch(/se descartó/);
    expect(propertyState(ALIAS).preparedVersions).toEqual([]);
  });

  it('una versión que no se pudo volver a leer no queda como lista', async () => {
    await addEvent(container, 'compra', { qa: true });
    fakeGtm.fail('gtm_version_read.get', '500 error', 5);
    await expect(prepare()).rejects.toThrow(/La versión se descartó/);
    expect(container.versions).toEqual([]);
    expect(propertyState(ALIAS).preparedVersions).toEqual([]);
  });

  it('si GTM no compila, no hay versión lista', async () => {
    await addEvent(container, 'compra', { qa: true });
    container.compilerError = true;
    await expect(prepare()).rejects.toThrow(/errores al compilar/);
    expect(propertyState(ALIAS).preparedVersions).toEqual([]);
  });

  it('si no se crea la versión, reactiva lo que había pausado para prepararla', async () => {
    await addEvent(container, 'compra', { qa: true });
    const held = await addEvent(container, 'registro');
    container.compilerError = true;
    await expect(prepare()).rejects.toThrow(/errores al compilar/);
    expect(tag(held.tagId).paused).toBeFalsy();
  });

  it('si no se crea la versión y no puede reactivarlos, nombra los que quedaron en pausa', async () => {
    await addEvent(container, 'compra', { qa: true });
    const held = await addEvent(container, 'registro');
    vi.spyOn(container, 'createVersion').mockImplementation(() => {
      fakeGtm.fail('gtm_tag_write.update', '403 Forbidden', 5);
      throw new Error('400 no se pudo');
    });
    await expect(prepare()).rejects.toThrow(/«Eventos de compra».*Quedaron en pausa en el workspace «GA4 registro»/);
    expect(tag(held.tagId).paused).toBe(true);
  });

  it('un tag de la carpeta del plugin cuyo registro se perdió no viaja activo sin QA', async () => {
    await addEvent(container, 'compra', { qa: true });
    const { entityId } = await gtm_create_tag(ALIAS, container.workspace().workspaceId, {
      ...ga4Event('registro'),
      firingTriggerId: ['2147479553'],
    } as never);
    updateState((state) => {
      state.managedEntities = state.managedEntities.filter((item) => item.gtmEntityId !== entityId);
    });
    const release = await prepare();
    const version = container.version(release.containerVersionId)!;
    expect(activeIn(version)).not.toContain(entityId);
    expect(release.onHold).toMatchObject([{ tagId: entityId, reason: expect.stringMatching(/prueba registrada/) }]);
  });

  it('un tag nuevo de otra persona, fuera de esa carpeta, sigue viajando con su aviso', async () => {
    await addEvent(container, 'compra', { qa: true });
    const foreign = container.addTag({ ...ga4Event('ajeno'), firingTriggerId: ['2147479553'] });
    const release = await prepare();
    expect(activeIn(container.version(release.containerVersionId)!)).toContain(foreign.tagId);
    expect(release.warnings.join(' ')).toContain('fuera del plugin');
  });

  it.each(['', '   ', 'agent-qa-1', '  agent-qa-x'])('no acepta el nombre %j', async (name) => {
    await expect(prepare({ name })).rejects.toThrow(/nombre/);
    expect(fakeGtm.writes()).toEqual([]);
  });

  it('una selección vacía o de otra propiedad se rechaza; no equivale a «todo»', async () => {
    await addEvent(container, 'compra', { qa: true });
    await expect(prepare({ itemIds: [] })).rejects.toThrow(/selección/);
    await expect(prepare({ itemIds: ['inventado'] })).rejects.toThrow(/selección/);
    expect(container.versions).toEqual([]);
  });

  it('con selección deja en pausa lo aprobado que no se eligió', async () => {
    const chosen = await addEvent(container, 'compra', { qa: true });
    const other = await addEvent(container, 'registro', { qa: true });
    const release = await prepare({ itemIds: [chosen.itemId] });
    expect(release.onHold).toMatchObject([{ tagId: other.tagId, reason: 'No se eligió para esta versión.' }]);
    expect(activeIn(container.version(release.containerVersionId)!)).toEqual([chosen.tagId]);
    // En la siguiente versión completa vuelve a activarse sola.
    const next = await prepare({ name: 'Completa' });
    expect(activeIn(container.version(next.containerVersionId)!)?.sort()).toEqual([chosen.tagId, other.tagId].sort());
  });

  it('avisa de lo ajeno y de lo que viaja sin su tag', async () => {
    const { triggerId } = await addEvent(container, 'compra', { qa: true });
    container.publishWorkspace();
    container.addTag({ name: 'Ajena', type: 'img' });
    container.addVariable(constant('Suelta', '1'));
    const { warnings, changes } = await prepare();
    expect(warnings.join(' ')).toMatch(/su tag no.*fuera del plugin/s);
    expect(changes.find((item) => item.name === 'Suelta')).toMatchObject({ travelsAlone: true, managed: false });
    expect(changes.some((item) => item.id === triggerId)).toBe(false);
  });

  it('cancelar antes de crear no deja versión', async () => {
    await addEvent(container, 'compra', { qa: true });
    const controller = new AbortController();
    const progress = (done: number) => void (done === 1 && controller.abort(new Error('cancelada')));
    await expect(prepareRelease(ALIAS, { name: 'x' }, { signal: controller.signal, progress })).rejects.toThrow(
      'cancelada'
    );
    expect(container.versions).toEqual([]);
  });

  it('una versión preparada no se puede borrar como descartada', async () => {
    await addEvent(container, 'compra', { qa: true });
    const { containerVersionId } = await prepare();
    await expect(gtm_delete_version(ALIAS, containerVersionId)).rejects.toThrow(/listas para publicar/);
  });
});

describe('revisar cambios', () => {
  it('muestra lo nuevo, lo cambiado y lo eliminado sin escribir en GTM', async () => {
    const kept = await addEvent(container, 'compra', { qa: true });
    const removed = await addEvent(container, 'registro', { qa: true });
    container.publishWorkspace();
    fakeGtm.calls = [];
    tag(kept.tagId).parameter![0]!.value = 'otro';
    container.workspace().tag.splice(container.workspace().tag.indexOf(tag(removed.tagId)), 1);
    const added = await addEvent(container, 'contacto');
    const review = await reviewRelease(ALIAS);
    expect(review.changes.filter((item) => item.type === 'tag').map(({ id, change }) => ({ id, change }))).toEqual([
      { id: kept.tagId, change: 'changed' },
      { id: added.tagId, change: 'added' },
      { id: removed.tagId, change: 'removed' },
    ]);
    expect(review.live?.containerVersionId).toBe('1');
    expect(review.onHold.map((item) => item.tagId)).toEqual([kept.tagId, added.tagId]);
    expect(fakeGtm.writes()).toEqual([]);
  });

  it('un trigger que cambió solo se avisa aunque su número coincida con el de un tag cambiado', () => {
    const before = { tag: [{ tagId: '5', name: 'a' }], trigger: [{ triggerId: '5', name: 't', type: 'click' }] };
    const after = { tag: [{ tagId: '5', name: 'b' }], trigger: [{ triggerId: '5', name: 't', type: 'timer' }] };
    expect(listChanges(before, after).find((item) => item.type === 'trigger')).toMatchObject({
      change: 'changed',
      travelsAlone: true,
    });
  });

  it('un trigger que acompaña a su tag no viaja solo; las rutas y huellas no son cambios', () => {
    const trigger = { triggerId: '7', ...customEvent('compra') };
    expect(
      listChanges(null, { tag: [{ tagId: '5', name: 'a', firingTriggerId: ['7'] }], trigger: [trigger] }).some(
        (item) => item.travelsAlone
      )
    ).toBe(false);
    expect(
      listChanges(
        { trigger: [{ ...trigger, path: 'a', fingerprint: '1' }] },
        { trigger: [{ ...trigger, path: 'b', fingerprint: '2', workspaceId: '3' }] }
      )
    ).toEqual([]);
  });
});

describe('comparación con lo publicado', () => {
  it('muestra el antes y el después de cada campo, y el HTML por líneas', async () => {
    const html = (value: string) => [{ type: 'template', key: 'html', value }];
    const custom = container.addTag({ name: '[Agent] HTML', type: 'html', parameter: html('uno\ndos\n') });
    container.publishWorkspace();
    tag(custom.tagId!).parameter = html('uno\ntres\n');
    tag(custom.tagId!).firingTriggerId = ['7'];
    const { changes } = await reviewRelease(ALIAS);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ name: 'HTML', change: 'changed' });
    const details = Object.fromEntries(changes[0]!.details.map((item) => [item.field, item]));
    expect(details['parameter.html']).toMatchObject({
      before: 'uno\ndos\n',
      after: 'uno\ntres\n',
      lines: '- dos\n+ tres',
    });
    expect(details.firingTriggerId).toMatchObject({ after: '["7"]' });
  });

  it('una versión completa también muestra plantillas y zonas', () => {
    const before = { customTemplate: [{ templateId: '3', name: 'Píxel', templateData: 'uno\ndos' }] };
    const after = {
      customTemplate: [{ templateId: '3', name: 'Píxel', templateData: 'uno\ntres' }],
      zone: [{ zoneId: '1', name: 'Socio' }],
    };
    expect(listChanges(before, after)).toEqual([]);
    expect(listChanges(before, after, new Set(), ALL_KINDS)).toMatchObject([
      { type: 'customTemplate', change: 'changed', details: [{ field: 'templateData', lines: '- dos\n+ tres' }] },
      { type: 'zone', name: 'Socio', change: 'added' },
    ]);
  });

  it('para apagar algo publicado hace falta allowPausingLive, y el resultado avisa qué se apaga', async () => {
    const { tagId } = await addEvent(container, 'compra', { qa: true });
    container.publishWorkspace();
    await gtm_pause_tag(ALIAS, container.workspace().workspaceId, tagId, 'Terminó');
    const versions = container.versions.length;
    await expect(prepare()).rejects.toThrow(/dejaría de medir.*compra.*diálogo de publicar/);
    expect(container.versions).toHaveLength(versions);
    const release = await prepare({ allowPausingLive: true });
    expect(release.warnings.join(' ')).toContain('dejan de medir: GA4 compra');
  });

  it('borrar un tag publicado llega a la versión solo si la persona acepta, y el sitio no cambia hasta publicarla', async () => {
    const gone = await addEvent(container, 'compra', { qa: true });
    const kept = await addEvent(container, 'registro', { qa: true });
    container.publishWorkspace();
    const live = container.liveVersionId;
    await gtm_delete_tag(ALIAS, container.workspace().workspaceId, gone.tagId);
    await expect(prepare()).rejects.toThrow(/dejaría de medir.*compra/);
    const release = await prepare({ allowPausingLive: true });
    expect(release.warnings.join(' ')).toContain('dejan de medir: GA4 compra');
    expect(activeIn(container.version(release.containerVersionId)!)).toEqual([kept.tagId]);
    expect(release.changes).toContainEqual(expect.objectContaining({ type: 'tag', id: gone.tagId, change: 'removed' }));
    expect(container.liveVersionId).toBe(live);
  });

  it('un tag nuevo que se borra antes de publicarse no deja nada en espera', async () => {
    const gone = await addEvent(container, 'compra');
    const kept = await addEvent(container, 'registro', { qa: true });
    await gtm_delete_tag(ALIAS, container.workspace().workspaceId, gone.tagId);
    const release = await prepare();
    expect(release.onHold).toEqual([]);
    expect(release.readyToPublish.map((item) => item.tagId)).toEqual([kept.tagId]);
  });

  it('un tag ajeno publicado que cambia o se apaga por fuera necesita allowPausingLive', async () => {
    const outside = container.addTag({
      name: 'Ajeno',
      type: 'gaawe',
      parameter: [{ type: 'template', key: 'eventName', value: 'uno' }],
    });
    container.publishWorkspace();
    tag(outside.tagId!).parameter = [{ type: 'template', key: 'eventName', value: 'dos' }];
    const release = await prepare();
    expect(release.warnings.join(' ')).toContain('Cambian sin haber pasado por el QA: Ajeno');

    tag(outside.tagId!).paused = true;
    await expect(prepare()).rejects.toThrow(/Ajeno/);
    expect((await prepare({ allowPausingLive: true })).warnings.join(' ')).toContain('dejan de medir: Ajeno');
  });

  it('«Vinculación de conversiones» sale sin prueba propia, con su aviso', async () => {
    const linker = await gtm_create_tag(ALIAS, container.workspace().workspaceId, {
      name: 'Vinculación de conversiones',
      type: 'gclidw',
      firingTriggerId: ['2147479573'],
      parameter: [],
    });
    const release = await prepare();
    expect(release.onHold).toEqual([]);
    expect(release.readyToPublish.map((item) => item.tagId)).toEqual([linker.entityId]);
    expect(release.warnings.join(' ')).toContain('no se prueba por separado');
  });

  it('explica por qué una persona dejó un tag en pausa', async () => {
    const { tagId } = await addEvent(container, 'compra', { qa: true });
    await gtm_pause_tag(ALIAS, container.workspace().workspaceId, tagId, 'Esperamos el aviso legal');
    const { onHold } = await reviewRelease(ALIAS);
    expect(onHold[0]!.reason).toContain('Esperamos el aviso legal');
    expect(onHold[0]!.reason).toMatch(/^Se pausó con el plugin/);
  });
});

describe('rechazos', () => {
  it('pedir rechazar todo alcanza lo que está por publicarse y no lo ya publicado sin cambios', async () => {
    const live = await addEvent(container, 'compra', { qa: true });
    container.publishWorkspace();
    const fresh = await addEvent(container, 'registro', { qa: true });
    const workspaceId = container.workspace().workspaceId;
    await markPendingItemsRejected({ propertyAlias: ALIAS, workspaceId, itemIds: 'all', note: 'Falta el precio' });
    expect((await getPendingItem(live.itemId)).rejectedAt).toBeNull();
    expect(await getPendingItem(fresh.itemId)).toMatchObject({
      rejectedAt: expect.any(String),
      rejectedNote: 'Falta el precio',
    });
  });

  it('rechazar todo alcanza un tag aprobado que solo cambió en su trigger o en una variable', async () => {
    const limit = container.addVariable(constant('Límite', '1'));
    const byTrigger = await addEvent(container, 'compra', { qa: true });
    const byVariable = await addEvent(container, 'registro', { qa: true, parameters: { limite: '{{Límite}}' } });
    const untouched = await addEvent(container, 'contacto', { qa: true });
    container.publishWorkspace();
    const workspace = container.workspace();
    workspace.trigger.find(
      (item) => item.triggerId === byTrigger.triggerId
    )!.customEventFilter![0]!.parameter![1]!.value = 'otro';
    workspace.variable.find((item) => item.variableId === limit.variableId)!.parameter![0]!.value = '2';
    await markPendingItemsRejected({ propertyAlias: ALIAS, workspaceId: workspace.workspaceId, itemIds: 'all' });
    expect((await getPendingItem(byTrigger.itemId)).rejectedAt).toEqual(expect.any(String));
    expect((await getPendingItem(byVariable.itemId)).rejectedAt).toEqual(expect.any(String));
    expect((await getPendingItem(untouched.itemId)).rejectedAt).toBeNull();
  });

  it('no alcanza pendientes de otra propiedad ni de otro workspace', async () => {
    const { itemId } = await addEvent(container, 'compra', { qa: true });
    const workspaceId = container.workspace().workspaceId;
    await markPendingItemsRejected({ propertyAlias: 'otra', workspaceId, itemIds: [itemId] });
    await markPendingItemsRejected({ propertyAlias: ALIAS, workspaceId: '99', itemIds: [itemId] });
    expect((await getPendingItem(itemId)).rejectedAt).toBeNull();
  });

  it('si no se puede leer lo publicado, no marca nada', async () => {
    const { itemId } = await addEvent(container, 'compra', { qa: true });
    fakeGtm.fail('gtm_version_read.live', '500', 5);
    await expect(
      markPendingItemsRejected({ propertyAlias: ALIAS, workspaceId: container.workspace().workspaceId, itemIds: 'all' })
    ).rejects.toThrow(/no se marcó ningún rechazo/);
    expect((await getPendingItem(itemId)).rejectedAt).toBeNull();
  });

  it('guarda la bitácora', async () => {
    for (const note of ['uno', 'dos'])
      await recordRejection({ propertyAlias: ALIAS, workspaceId: '1', rejectedBy: 'Ana', note });
    expect(readState().rejections.map((item) => item.note)).toEqual(['uno', 'dos']);
  });
});

describe('historial', () => {
  it('distingue lo preparado de lo publicado por fuera, sin inventar quién fue', async () => {
    await addEvent(container, 'compra', { qa: true });
    const { containerVersionId } = await prepare();
    expect(await releaseHistory(ALIAS)).toMatchObject({
      current: null,
      publications: [],
      waiting: { containerVersionId },
    });

    container.publish(containerVersionId);
    let history = await releaseHistory(ALIAS);
    expect(history.waiting).toBeNull();
    expect(history.publications).toMatchObject([
      { containerVersionId, origin: 'Preparada con el plugin', publishedBy: 'desconocido', isRollback: false },
    ]);

    const outside = container.addVersion({ name: 'A mano' }).containerVersionId!;
    container.publish(outside);
    history = await releaseHistory(ALIAS);
    expect(history.publications[0]).toMatchObject({
      containerVersionId: outside,
      origin: 'Publicada por fuera del plugin',
      isRollback: false,
    });

    container.publish(containerVersionId);
    history = await releaseHistory(ALIAS);
    expect(history.publications[0]).toMatchObject({ containerVersionId, isRollback: true });
    expect(history.publications).toHaveLength(3);
    // Consultar otra vez no agrega nada.
    expect(await releaseHistory(ALIAS)).toEqual(history);
  });
});

describe('volver atrás', () => {
  it('explica los pasos y no cambia nada en GTM', async () => {
    const { tagId } = await addEvent(container, 'compra', { qa: true });
    container.publishWorkspace('Primera');
    await releaseHistory(ALIAS);
    tag(tagId).parameter![0]!.value = 'roto';
    container.publishWorkspace('Segunda');
    const rollback = await explainRollback(ALIAS);
    expect(rollback).toMatchObject({
      from: { containerVersionId: '2', name: 'Segunda' },
      to: { containerVersionId: '1', name: 'Primera' },
      changes: [{ id: tagId, change: 'changed' }],
    });
    expect(rollback.steps[0]).toMatch(/^Pídeme volver a la versión/);
    expect(rollback.steps.join(' ')).toMatch(/Publicar/);
    expect(rollback.warnings).toHaveLength(1);
    expect(fakeGtm.writes()).toEqual([]);
    expect(container.liveVersionId).toBe('2');
  });

  it('después de revertir no propone volver a la versión que se sacó', async () => {
    for (const name of ['Primera', 'Segunda', 'Con error']) {
      container.publishWorkspace(name);
      await releaseHistory(ALIAS);
    }
    container.publish('2');
    expect((await explainRollback(ALIAS)).to.containerVersionId).toBe('1');
  });

  it('avisa si no consta que esa versión estuvo publicada', async () => {
    container.addVersion({ name: 'Nunca' });
    container.publishWorkspace();
    expect((await explainRollback(ALIAS, '1')).warnings[0]).toMatch(/No consta/);
  });

  it('no propone una versión de prueba, la misma, ni una inventada', async () => {
    await expect(explainRollback(ALIAS)).rejects.toThrow(/nada publicado/);
    container.addVersion({ name: 'agent-qa-1' });
    container.publishWorkspace();
    await expect(explainRollback(ALIAS)).rejects.toThrow(/No conozco/);
    await expect(explainRollback(ALIAS, '1')).rejects.toThrow(/solo para probar/);
    await expect(explainRollback(ALIAS, '2')).rejects.toThrow(/ya es la publicada/);
    await expect(explainRollback(ALIAS, '99')).rejects.toMatchObject({ code: 'GTM_NOT_FOUND' });
  });
});
