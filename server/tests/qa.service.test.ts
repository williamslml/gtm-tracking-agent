/** QA de los pendientes de un workspace: lote, reintentos, cancelación, prueba cruzada y aprobación manual. */
import { existsSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/stape/gateway.js', async () => (await import('./helpers/fake-gtm.js')).gatewayMock());
vi.mock('../src/browser/sessions.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/browser/sessions.js')>()),
  closeAllQaSessions: vi.fn(async () => undefined),
  closeQaSession: vi.fn(async () => undefined),
}));
vi.mock('../src/browser/runner.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/browser/runner.js')>()),
  runQaSuite: vi.fn(),
  runPairedQaSuite: vi.fn(),
}));

import { runPairedQaSuite, runQaSuite } from '../src/browser/runner.js';
import { closeAllQaSessions, closeQaSession } from '../src/browser/sessions.js';
import type { QASuiteResult } from '../src/browser/types.js';
import { testedFingerprint } from '../src/catalog/config-fingerprint.js';
import { setContainerRole } from '../src/gtm/container-roles.js';
import { recordEventContract } from '../src/gtm/contracts.js';
import { getProperty } from '../src/gtm/client.js';
import { getPendingItem, registerPendingItem, updatePendingItemQaResult } from '../src/gtm/pending-items.js';
import { MAX_RETRIES_PER_ITEM } from '../src/qa/failure-classifier.js';
import { AppError } from '../src/lib/errors.js';
import { updateState } from '../src/store/state.js';
import { approveBlockedItems, describeBlockedItem, runQa, setRetryDelayForTests } from '../src/qa/service.js';
import { fakeGtm, registerTestProperty, type FakeContainer } from './helpers/fake-gtm.js';

const suite = vi.mocked(runQaSuite);
const paired = vi.mocked(runPairedQaSuite);

const result = (itemId: string, error?: string): QASuiteResult => ({
  itemId,
  sessionId: 'sesion',
  passed: error === undefined,
  expectedEvent: 'evento',
  observedDataLayer: [],
  ...(error ? { error } : {}),
});
const NOT_FOUND = 'waiting for selector "#cta" failed';
const BLOCKED = 'page.goto: net::ERR_CONNECTION_RESET';

/** Cada llamada usa la siguiente respuesta; la última se repite. */
function answer(...errors: Array<string | undefined>): void {
  let call = 0;
  suite.mockImplementation(async (config) =>
    config.items.map((item) => result(item.itemId, errors[Math.min(call++, errors.length - 1)]))
  );
}

async function addEvent(
  alias: string,
  container: FakeContainer,
  name: string
): Promise<{ itemId: string; tagId: string }> {
  const trigger = container.addTrigger({ name: `${name} (trigger)`, type: 'customEvent' });
  const tag = container.addTag({
    name,
    type: 'html',
    firingTriggerId: [trigger.triggerId!],
    parameter: [{ type: 'template', key: 'html', value: name }],
  });
  const { id } = await registerPendingItem(
    alias,
    container.workspace().workspaceId,
    { entityType: 'tag', entityId: tag.tagId!, entityName: name },
    { baseUrl: 'https://sitio.test', interactions: [{ type: 'click', selector: '#cta' }], expectedEvent: 'evento' }
  );
  return { itemId: id, tagId: tag.tagId! };
}

let container: FakeContainer;

beforeEach(async () => {
  vi.clearAllMocks();
  fakeGtm.reset();
  setRetryDelayForTests(0);
  answer(undefined);
  container = await registerTestProperty('sitio');
});

describe('lote', () => {
  it('trae lo publicado antes de probar y solo se detiene si hay un choque', async () => {
    await addEvent('sitio', container, 'Uno');
    expect((await runQa('sitio')).items).toMatchObject([{ status: 'approved' }]);
    expect(fakeGtm.callsTo('gtm_workspace_write.sync')).toHaveLength(1);
    await addEvent('sitio', container, 'Dos');
    const mine = container.workspace().tag.at(-1)!;
    container.workspace().conflicts = [
      { entityInWorkspace: { tag: mine }, entityInBaseVersion: { tag: { ...mine, name: 'Otro' } } },
    ];
    await expect(runQa('sitio')).rejects.toMatchObject({
      code: 'GTM_CONFLICT',
      message: expect.stringMatching(/«Dos»[\s\S]*gtm_resolve_conflict/),
    });
  });

  it('lee el environment y la versión una vez, y comprueba al final de cada prueba que se sirva la misma', async () => {
    for (const name of ['Uno', 'Dos', 'Tres']) await addEvent('sitio', container, name);
    answer(NOT_FOUND, undefined);
    const before = fakeGtm.callsTo('gtm_version_header_read.list').length;
    expect((await runQa('sitio')).items).toHaveLength(3);
    expect(suite).toHaveBeenCalledTimes(4);
    expect(fakeGtm.callsTo('gtm_environment_read.list')).toHaveLength(1);
    // Una al crear la versión (limpieza), una al empezar y una después de cada intento.
    expect(fakeGtm.callsTo('gtm_version_header_read.list').length - before).toBeLessThanOrEqual(6);
  });

  it('si la configuración de un aprobado cambió, su evidencia deja de valer y se prueba de nuevo', async () => {
    const changed = await addEvent('sitio', container, 'Uno');
    const same = await addEvent('sitio', container, 'Dos');
    const first = await runQa('sitio');
    expect(first.items[0]!.evidence).toEqual([
      expect.objectContaining({ status: 'passed', fingerprint: expect.any(String) }),
    ]);
    container
      .workspace((await getPendingItem(changed.itemId)).workspaceId)
      .tag.find((tag) => tag.tagId === changed.tagId)!.parameter = [{ type: 'template', key: 'html', value: 'otro' }];
    const report = await runQa('sitio');
    expect(report.items.map((item) => item.itemId)).toEqual([changed.itemId]);
    expect(report.items.map((item) => item.itemId)).not.toContain(same.itemId);
  });

  it('un rechazado no vuelve a entrar solo; pedido por su ID se prueba y deja de estar rechazado', async () => {
    const { itemId } = await addEvent('sitio', container, 'Uno');
    updateState((state) => {
      state.pendingItems.find((item) => item.id === itemId)!.rejectedAt = '2026-01-01T00:00:00.000Z';
    });
    expect((await runQa('sitio')).items).toEqual([]);
    expect((await getPendingItem(itemId)).rejectedAt).not.toBeNull();
    expect((await runQa('sitio', { itemIds: [itemId] })).items).toMatchObject([{ status: 'approved' }]);
    expect((await getPendingItem(itemId)).rejectedAt).toBeNull();
  });

  it('un error a mitad de la corrida conserva lo ya probado y dice qué quedó sin probar', async () => {
    const first = await addEvent('sitio', container, 'Uno');
    const second = await addEvent('sitio', container, 'Dos');
    const third = await addEvent('sitio', container, 'Tres');
    let call = 0;
    suite.mockImplementation(async (config) => {
      if (++call === 2) throw new AppError('GTM_API_ERROR', 'GTM no respondió.');
      return config.items.map((item) => result(item.itemId));
    });
    const report = await runQa('sitio', { itemIds: [first, second, third].map((item) => item.itemId) });
    expect(report.items.map((item) => item.itemId)).toEqual([first.itemId, third.itemId]);
    expect(report.notTested).toEqual([{ itemId: second.itemId, entityName: 'Dos', reason: 'GTM no respondió.' }]);
  });

  it('sin cuota no insiste con los demás', async () => {
    const ids = [];
    for (const name of ['Uno', 'Dos', 'Tres']) ids.push((await addEvent('sitio', container, name)).itemId);
    suite.mockImplementationOnce(async (config) => config.items.map((item) => result(item.itemId)));
    suite.mockRejectedValueOnce(new AppError('GTM_QUOTA_EXCEEDED', 'Google limitó las consultas.'));
    const report = await runQa('sitio', { itemIds: ids });
    expect(suite).toHaveBeenCalledTimes(2);
    expect(report.items).toHaveLength(1);
    expect(report.notTested?.map((item) => item.itemId)).toEqual(ids.slice(1));
  });

  it('si la prueba nueva se corta, conserva la aprobación y la evidencia que había', async () => {
    const { itemId } = await addEvent('sitio', container, 'Uno');
    await runQa('sitio');
    const before = await getPendingItem(itemId);
    suite.mockRejectedValueOnce(new AppError('GTM_API_ERROR', 'GTM no respondió.'));
    await expect(runQa('sitio', { itemIds: [itemId] })).rejects.toThrow('GTM no respondió.');
    const after = await getPendingItem(itemId);
    expect(after).toMatchObject({ qaStatus: 'approved', approvedFingerprint: before.approvedFingerprint });
    expect(after.evidence).toEqual(before.evidence);
  });

  it('al cancelar a mitad devuelve lo ya probado y dice qué faltó', async () => {
    for (const name of ['Uno', 'Dos']) await addEvent('sitio', container, name);
    const controller = new AbortController();
    const progress = (done: number) => void (done === 1 && controller.abort());
    const report = await runQa('sitio', {}, { signal: controller.signal, progress });
    expect(report.items).toMatchObject([{ status: 'approved' }]);
    expect(report.notTested).toMatchObject([{ reason: expect.stringMatching(/canceló/) }]);
    expect([report.items[0]!.entityName, report.notTested![0]!.entityName].sort()).toEqual(['Dos', 'Uno']);
  });

  it('prueba lo que no está aprobado contra una sola versión y nunca publica', async () => {
    const first = await addEvent('sitio', container, 'Uno');
    const second = await addEvent('sitio', container, 'Dos');
    const approved = await addEvent('sitio', container, 'Aprobado');
    await updatePendingItemQaResult(approved.itemId, 'approved', null, 'huella');
    answer(undefined, 'Un parámetro llegó sin valor');
    const progress = vi.fn();

    const report = await runQa('sitio', {}, { progress });

    const tested = [first, second].map((event) => event.itemId);
    expect(report.items.map((item) => item.itemId).sort()).toEqual([...tested].sort());
    expect(report.items.map((item) => [item.status, item.attempts])).toEqual([
      ['approved', 1],
      ['in_review', 1],
    ]);
    expect(suite).toHaveBeenCalledTimes(2);
    expect(suite.mock.calls[0]![0]).toMatchObject({
      baseUrl: 'https://sitio.test',
      environmentId: '2',
      authorizationCode: 'codigo-de-prueba',
    });

    expect(container.versions).toHaveLength(1);
    expect(container.versions[0]).toMatchObject({
      containerVersionId: report.containerVersionId,
      name: expect.stringMatching(/^agent-qa-/),
    });
    expect(container.liveVersionId).toBeNull();
    expect(fakeGtm.writes().filter((call) => /publish|setLatest/i.test(call))).toEqual([]);

    // Lo que ya estaba resuelto no cambia.
    expect(await getPendingItem(approved.itemId)).toMatchObject({
      qaStatus: 'approved',
      approvedFingerprint: 'huella',
    });
    expect(progress).toHaveBeenNthCalledWith(1, 0, 2, 'Creando la versión de prueba');
    expect(progress).toHaveBeenLastCalledWith(2, 2, 'QA terminado');
  });

  it('guarda la huella de lo que probó y el detalle en un archivo de evidencia', async () => {
    const { itemId, tagId } = await addEvent('sitio', container, 'Uno');
    const { containerVersionId } = await runQa('sitio');
    const item = await getPendingItem(itemId);
    expect(item.approvedFingerprint).toBe(testedFingerprint(container.version(containerVersionId!)!, tagId));
    const saved = item.lastQaResult as { passed: boolean; attempt: number; evidenceFile: string };
    expect(saved).toMatchObject({ passed: true, attempt: 1 });
    expect(existsSync(saved.evidenceFile)).toBe(true);
  });

  it('sigue al workspace nuevo que GTM deja al crear la versión', async () => {
    const { itemId } = await addEvent('sitio', container, 'Uno');
    const before = container.workspace().workspaceId;
    await runQa('sitio');
    const after = container.workspace().workspaceId;
    expect(after).not.toBe(before);
    expect((await getProperty('sitio')).activeWorkspaceId).toBe(after);
    expect((await getPendingItem(itemId)).workspaceId).toBe(after);
  });

  it('sin nada que probar no crea ninguna versión', async () => {
    const { itemId } = await addEvent('sitio', container, 'Uno');
    await updatePendingItemQaResult(itemId, 'approved', null, 'huella');
    expect(await runQa('sitio')).toEqual({ containerVersionId: null, items: [] });
    expect(container.versions).toEqual([]);
    expect(suite).not.toHaveBeenCalled();
  });

  it('un pendiente pedido por su ID se repite aunque esté aprobado, y pierde la aprobación si falla', async () => {
    const { itemId } = await addEvent('sitio', container, 'Uno');
    await addEvent('sitio', container, 'Dos');
    await updatePendingItemQaResult(itemId, 'approved', null, 'huella');
    answer('Un parámetro llegó sin valor');
    const report = await runQa('sitio', { itemIds: [itemId] });
    expect(report.items).toMatchObject([{ itemId, status: 'in_review' }]);
    expect(await getPendingItem(itemId)).toMatchObject({ qaStatus: 'in_review', approvedFingerprint: null });
  });

  it('rechaza un pendiente de otra propiedad o ya reemplazado, sin crear versiones', async () => {
    const other = await registerTestProperty('otro');
    const foreign = await addEvent('otro', other, 'Ajeno');
    await expect(runQa('sitio', { itemIds: [foreign.itemId] })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

    const old = await addEvent('sitio', container, 'Uno');
    await registerPendingItem(
      'sitio',
      container.workspace().workspaceId,
      { entityType: 'tag', entityId: old.tagId, entityName: 'Uno' },
      { baseUrl: 'https://sitio.test', interactions: [], expectedEvent: 'evento' }
    );
    await expect(runQa('sitio', { itemIds: [old.itemId] })).rejects.toThrow(/reemplazados.*Uno/);
    expect(container.versions).toEqual([]);
  });

  it('dos corridas en la misma propiedad van una detrás de otra', async () => {
    await addEvent('sitio', container, 'Uno');
    let running = 0;
    let most = 0;
    suite.mockImplementation(async (config) => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 60));
      running--;
      return config.items.map((item) => result(item.itemId, 'Un parámetro llegó sin valor'));
    });
    await Promise.all([runQa('sitio'), runQa('sitio')]);
    expect(suite).toHaveBeenCalledTimes(2);
    expect(most).toBe(1);
  });
});

describe('reintentos', () => {
  it('un fallo pasajero se repite y aprueba', async () => {
    await addEvent('sitio', container, 'Uno');
    answer(NOT_FOUND, undefined);
    const report = await runQa('sitio');
    expect(report.items).toMatchObject([{ status: 'approved', attempts: 2 }]);
    // El navegador del intento que falló no se queda abierto; el del último, sí, para consultarlo.
    expect(closeQaSession).toHaveBeenCalledTimes(1);
    expect(container.versions).toHaveLength(1);
  });

  it('se detiene en el máximo de intentos por pendiente y pide revisión', async () => {
    await addEvent('sitio', container, 'Uno');
    await addEvent('sitio', container, 'Dos');
    answer(NOT_FOUND);
    const report = await runQa('sitio');
    expect(suite).toHaveBeenCalledTimes(MAX_RETRIES_PER_ITEM * 2);
    expect(report.items.map((item) => [item.status, item.attempts])).toEqual([
      ['in_review', 3],
      ['in_review', 3],
    ]);
    expect(report.items[0]!.reason).toMatch(/después de 3 intentos/);
  });

  it('no repite sola una prueba que ya hizo un envío real al sitio', async () => {
    await addEvent('sitio', container, 'Uno');
    suite.mockImplementation(async (config) =>
      config.items.map((item) => ({ ...result(item.itemId, NOT_FOUND), sentToSite: true }))
    );
    const report = await runQa('sitio');
    expect(suite).toHaveBeenCalledTimes(1);
    expect(report.items).toMatchObject([{ status: 'in_review', attempts: 1 }]);
    expect(report.items[0]!.reason).toMatch(/hizo un envío real al sitio/);
  });

  it('un bloqueo del sitio no se reintenta: queda para comprobar a mano', async () => {
    await addEvent('sitio', container, 'Uno');
    answer(BLOCKED);
    expect((await runQa('sitio')).items).toMatchObject([{ status: 'manual_required', attempts: 1 }]);
    expect(suite).toHaveBeenCalledTimes(1);
  });
});

describe('cancelación', () => {
  it.each([
    ['un error sin causa conocida', 'Target page, context or browser has been closed'],
    ['un error que parece un bloqueo del sitio', 'page.goto: net::ERR_ABORTED'],
  ])('a mitad de la prueba cierra el navegador y no guarda el resultado (%s)', async (_name, error) => {
    const { itemId } = await addEvent('sitio', container, 'Uno');
    const second = await addEvent('sitio', container, 'Dos');
    const controller = new AbortController();
    suite.mockImplementation(async (config) => {
      controller.abort(new Error('cancelado'));
      return config.items.map((item) => result(item.itemId, error));
    });
    await expect(runQa('sitio', { itemIds: [itemId, second.itemId] }, { signal: controller.signal })).rejects.toThrow(
      'cancelado'
    );
    expect(closeAllQaSessions).toHaveBeenCalled();
    expect(suite).toHaveBeenCalledTimes(1);
    expect(await getPendingItem(itemId)).toMatchObject({ qaStatus: 'pending', lastQaResult: null });
    expect(await getPendingItem(second.itemId)).toMatchObject({ qaStatus: 'pending', lastQaResult: null });
  });

  it('durante la espera entre intentos corta de inmediato y libera la propiedad', async () => {
    await addEvent('sitio', container, 'Uno');
    answer(NOT_FOUND);
    setRetryDelayForTests(60_000);
    const controller = new AbortController();
    const run = runQa('sitio', {}, { signal: controller.signal });
    // Con el equipo cargado, llegar al primer intento puede pasar el segundo que espera vi.waitFor por defecto.
    await vi.waitFor(() => expect(suite).toHaveBeenCalledTimes(1), { timeout: 30_000 });
    controller.abort(new Error('cancelado'));
    await expect(run).rejects.toThrow('cancelado');

    answer(undefined);
    expect((await runQa('sitio')).items).toMatchObject([{ status: 'approved' }]);
  });

  it('cancelada antes de empezar no crea ninguna versión', async () => {
    await addEvent('sitio', container, 'Uno');
    await expect(runQa('sitio', {}, { signal: AbortSignal.abort(new Error('cancelado')) })).rejects.toThrow(
      'cancelado'
    );
    expect(container.versions).toEqual([]);
  });

  it('una corrida terminada no deja nada escuchando la cancelación', async () => {
    await addEvent('sitio', container, 'Uno');
    const controller = new AbortController();
    await runQa('sitio', {}, { signal: controller.signal });
    controller.abort();
    expect(closeAllQaSessions).not.toHaveBeenCalled();
  });
});

describe('prueba cruzada entre contenedores', () => {
  const contract = (emitter: [string, string], receiver: [string, string]) =>
    recordEventContract({
      eventName: 'evento',
      emitterProperty: emitter[0],
      emitterItemId: emitter[1],
      receiverProperty: receiver[0],
      receiverItemId: receiver[1],
      parametersSchema: {},
      mechanism: 'dataLayer',
    });

  it.each(['emisor', 'receptor'])(
    'pedida desde el %s, crea una versión en cada contenedor y resuelve los dos lados',
    async (side) => {
      const other = await registerTestProperty('otro');
      const emitter = await addEvent('sitio', container, 'Emite');
      const receiver = await addEvent('otro', other, 'Recibe');
      await contract(['sitio', emitter.itemId], ['otro', receiver.itemId]);
      paired.mockImplementation(async (config) => [result(config.emitter.itemId), result(config.receiver.itemId)]);

      const report = await runQa(side === 'emisor' ? 'sitio' : 'otro');

      const sides = [
        { itemId: emitter.itemId, propertyAlias: 'sitio', status: 'approved' },
        { itemId: receiver.itemId, propertyAlias: 'otro', status: 'approved' },
      ];
      expect(report.items).toMatchObject(side === 'emisor' ? sides : [...sides].reverse());
      expect(suite).not.toHaveBeenCalled();
      expect(paired).toHaveBeenCalledTimes(1);
      const config = paired.mock.calls[0]![0];
      expect([config.emitter.itemId, config.receiver.itemId]).toEqual([emitter.itemId, receiver.itemId]);
      expect(Object.keys(config.containerConfigs).sort()).toEqual([container.publicId, other.publicId].sort());
      expect([container.versions.length, other.versions.length]).toEqual([1, 1]);
      for (const { itemId } of [emitter, receiver])
        expect(await getPendingItem(itemId)).toMatchObject({
          qaStatus: 'approved',
          approvedFingerprint: expect.any(String),
        });
    }
  );

  async function crossed() {
    const other = await registerTestProperty('otro');
    const emitter = await addEvent('sitio', container, 'Emite');
    const receiver = await addEvent('otro', other, 'Recibe');
    await contract(['sitio', emitter.itemId], ['otro', receiver.itemId]);
    return { emitter, receiver };
  }

  it('un fallo pasajero solo en la pareja repite la prueba de los dos', async () => {
    const { emitter, receiver } = await crossed();
    paired
      .mockImplementationOnce(async (config) => [
        result(config.emitter.itemId),
        result(config.receiver.itemId, NOT_FOUND),
      ])
      .mockImplementation(async (config) => [result(config.emitter.itemId), result(config.receiver.itemId)]);
    const { items } = await runQa('sitio');
    expect(paired).toHaveBeenCalledTimes(2);
    expect(items).toMatchObject([
      { itemId: emitter.itemId, status: 'approved', attempts: 2 },
      { itemId: receiver.itemId, status: 'approved', attempts: 2 },
    ]);
  });

  it('si la pareja no se recupera, sale en el reporte con su motivo y nunca queda sin resultado', async () => {
    const { receiver } = await crossed();
    paired.mockImplementation(async (config) => [
      result(config.emitter.itemId),
      result(config.receiver.itemId, NOT_FOUND),
    ]);
    const { items } = await runQa('sitio');
    expect(paired).toHaveBeenCalledTimes(MAX_RETRIES_PER_ITEM);
    expect(items).toMatchObject([
      { status: 'approved' },
      {
        itemId: receiver.itemId,
        propertyAlias: 'otro',
        status: 'in_review',
        reason: expect.stringMatching(/después de 3 intentos/),
      },
    ]);
    expect((await getPendingItem(receiver.itemId)).qaStatus).toBe('in_review');
  });

  it('cada lado muestra el resultado del último intento, no uno anterior', async () => {
    const { emitter } = await crossed();
    paired
      .mockImplementationOnce(async (config) => [
        result(config.emitter.itemId),
        result(config.receiver.itemId, NOT_FOUND),
      ])
      .mockImplementation(async (config) => [
        result(config.emitter.itemId, 'Un parámetro llegó sin valor'),
        result(config.receiver.itemId),
      ]);
    const { items } = await runQa('sitio');
    expect(items).toMatchObject([
      { itemId: emitter.itemId, status: 'in_review', reason: expect.stringMatching(/vacío/) },
      { status: 'approved' },
    ]);
    expect((await getPendingItem(emitter.itemId)).approvedFingerprint).toBeNull();
  });

  it('si los dos lados están en el lote, se prueban una sola vez', async () => {
    const emitter = await addEvent('sitio', container, 'Emite');
    const receiver = await addEvent('sitio', container, 'Recibe');
    await contract(['sitio', emitter.itemId], ['sitio', receiver.itemId]);
    paired.mockImplementation(async (config) => [result(config.emitter.itemId), result(config.receiver.itemId)]);
    await runQa('sitio');
    expect(paired).toHaveBeenCalledTimes(1);
    expect(container.versions).toHaveLength(1);
    for (const { itemId } of [emitter, receiver]) expect((await getPendingItem(itemId)).qaStatus).toBe('approved');
  });

  it('cancelar no deja resultado en ninguno de los dos lados', async () => {
    const other = await registerTestProperty('otro');
    const emitter = await addEvent('sitio', container, 'Emite');
    const receiver = await addEvent('otro', other, 'Recibe');
    await contract(['sitio', emitter.itemId], ['otro', receiver.itemId]);
    const controller = new AbortController();
    paired.mockImplementation(async (config) => {
      controller.abort(new Error('cancelado'));
      return [result(config.emitter.itemId, BLOCKED), result(config.receiver.itemId, BLOCKED)];
    });
    await expect(runQa('sitio', {}, { signal: controller.signal })).rejects.toThrow('cancelado');
    for (const { itemId } of [emitter, receiver])
      expect(await getPendingItem(itemId)).toMatchObject({ qaStatus: 'pending', lastQaResult: null });
  });
});

describe('aprobación a mano', () => {
  /** Aprueba uno con la huella que vio la persona y falla con el motivo si queda fuera. */
  async function approveOne(alias: string, itemId: string, note: string, by: string) {
    const fingerprint = (await getPendingItem(itemId)).testedFingerprint ?? '';
    const { approved, excluded } = await approveBlockedItems(alias, [{ itemId, fingerprint }], note, by);
    if (excluded[0]) throw new Error(excluded[0].reason);
    expect(approved.map((item) => item.itemId)).toEqual([itemId]);
  }

  async function blocked() {
    const event = await addEvent('sitio', container, 'Uno');
    answer(BLOCKED);
    await runQa('sitio');
    return event;
  }

  it('aprueba lo que el sitio bloqueó, con la nota, quién y la huella de lo que hay en el workspace', async () => {
    const { itemId, tagId } = await blocked();
    await approveOne('sitio', itemId, '  Lo vi en Tag Assistant  ', 'persona@ejemplo.com');
    expect(await getPendingItem(itemId)).toMatchObject({
      qaStatus: 'approved',
      manualApprovalNote: 'Lo vi en Tag Assistant',
      manualApprovedBy: 'persona@ejemplo.com',
      manualApprovedAt: expect.any(String),
      approvedFingerprint: testedFingerprint(container.workspace(), tagId),
    });
  });

  it('no aprueba algo que cambió después de la prueba', async () => {
    const { itemId, tagId } = await blocked();
    const tag = container.workspace().tag.find((item) => item.tagId === tagId)!;
    expect((await describeBlockedItem('sitio', itemId)).summary).toMatch(/Evento: .*Tipo de tag: .*Página: /s);
    tag.parameter = [{ type: 'template', key: 'eventName', value: 'otro_evento' }];
    await expect(approveOne('sitio', itemId, 'Comprobado', 'persona@ejemplo.com')).rejects.toThrow(
      /cambió después de la prueba/
    );
    expect((await getPendingItem(itemId)).qaStatus).toBe('manual_required');
  });

  it('no aprueba si la configuración ya no es la que se mostró en el diálogo', async () => {
    const { itemId } = await blocked();
    const { excluded } = await approveBlockedItems('sitio', [{ itemId, fingerprint: 'otra' }], 'nota', 'p@ejemplo.com');
    expect(excluded).toMatchObject([{ itemId, reason: expect.stringMatching(/cambió mientras respondías/) }]);
    expect((await getPendingItem(itemId)).qaStatus).toBe('manual_required');
  });

  it('volver a probar borra la aprobación manual', async () => {
    const { itemId } = await blocked();
    await approveOne('sitio', itemId, 'Comprobado', 'persona@ejemplo.com');
    await runQa('sitio', { itemIds: [itemId] });
    expect(await getPendingItem(itemId)).toMatchObject({
      qaStatus: 'manual_required',
      manualApprovalNote: null,
      manualApprovedBy: null,
    });
  });

  it('no acepta un evento que falló, uno sin probar, uno ajeno ni una nota vacía', async () => {
    const { itemId } = await blocked();
    await expect(approveOne('sitio', itemId, '   ', 'persona@ejemplo.com')).rejects.toThrow(/nota/);
    await registerTestProperty('otro');
    await expect(approveOne('otro', itemId, 'nota', 'persona@ejemplo.com')).rejects.toThrow(/no pertenece/);

    const untested = await addEvent('sitio', container, 'Sin probar');
    await expect(approveOne('sitio', untested.itemId, 'nota', 'persona@ejemplo.com')).rejects.toThrow(
      /Solo se aprueba a mano/
    );
    await updatePendingItemQaResult(untested.itemId, 'in_review', null);
    await expect(approveOne('sitio', untested.itemId, 'nota', 'persona@ejemplo.com')).rejects.toThrow(
      /Solo se aprueba a mano/
    );
    expect((await getPendingItem(itemId)).qaStatus).toBe('manual_required');
  });

  it('no aprueba un tag que ya no existe', async () => {
    const { itemId } = await blocked();
    container.workspace().tag = [];
    await expect(approveOne('sitio', itemId, 'nota', 'persona@ejemplo.com')).rejects.toThrow(
      /ya no está en el workspace/
    );
    expect((await getPendingItem(itemId)).qaStatus).toBe('manual_required');
  });
});

describe('distribuidor de un evento que el constructor todavía no publicó', () => {
  async function roles() {
    const other = await registerTestProperty('otro');
    await setContainerRole('sitio', { roles: ['builder'] }, 'persona@ejemplo.com');
    await setContainerRole('otro', { roles: ['tracking'], receivesFrom: ['sitio'] }, 'persona@ejemplo.com');
    return other;
  }

  it('si el constructor está aprobado, carga también su versión de prueba', async () => {
    const other = await roles();
    const builder = await addEvent('sitio', container, 'Emite');
    await runQa('sitio');
    const receiver = await addEvent('otro', other, 'Recibe');
    suite.mockClear();

    const { items } = await runQa('otro');

    expect(Object.keys(suite.mock.calls[0]![0].containerConfigs!).sort()).toEqual(
      [container.publicId, other.publicId].sort()
    );
    expect(items).toMatchObject([
      { itemId: receiver.itemId, status: 'approved', reason: expect.stringMatching(/«sitio»/) },
    ]);
    expect([container.versions.length, other.versions.length]).toEqual([2, 1]);
    expect((await getPendingItem(builder.itemId)).qaStatus).toBe('approved');
    expect(container.liveVersionId).toBeNull();
  });

  it('sin aprobar, no la carga y el fallo dice qué probar primero, sin reintentar', async () => {
    const other = await roles();
    await addEvent('sitio', container, 'Emite');
    await addEvent('otro', other, 'Recibe');
    answer('page.waitForFunction: Timeout 5000ms exceeded.');

    const { items } = await runQa('otro');

    expect(Object.keys(suite.mock.calls[0]![0].containerConfigs!)).toEqual([other.publicId]);
    expect(suite).toHaveBeenCalledTimes(1);
    expect(items).toMatchObject([
      { status: 'in_review', reason: expect.stringMatching(/prueba primero/i), evidence: [{ status: 'not_run' }] },
    ]);
    expect(container.versions).toHaveLength(0);
  });

  it('si el constructor cambió después de aprobarse, no carga su versión y dice qué probar primero', async () => {
    const other = await roles();
    const builder = await addEvent('sitio', container, 'Emite');
    await runQa('sitio');
    container
      .workspace((await getPendingItem(builder.itemId)).workspaceId)
      .tag.find((tag) => tag.tagId === builder.tagId)!.parameter = [{ type: 'template', key: 'html', value: 'otro' }];
    await addEvent('otro', other, 'Recibe');
    answer('page.waitForFunction: Timeout 5000ms exceeded.');
    suite.mockClear();

    const { items } = await runQa('otro');

    expect(Object.keys(suite.mock.calls[0]![0].containerConfigs!)).toEqual([other.publicId]);
    expect(items).toMatchObject([{ status: 'in_review', reason: expect.stringMatching(/prueba primero/i) }]);
  });

  it('si el constructor ya lo publicó, se prueba como siempre', async () => {
    const other = await roles();
    await addEvent('sitio', container, 'Emite');
    await runQa('sitio');
    container.publishWorkspace();
    await addEvent('otro', other, 'Recibe');
    suite.mockClear();

    await runQa('otro');

    expect(Object.keys(suite.mock.calls[0]![0].containerConfigs!)).toEqual([other.publicId]);
  });
});
