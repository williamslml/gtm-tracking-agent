/** Publicar una versión o volver a una anterior: solo con la confirmación de la persona. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/stape/gateway.js', async () => (await import('./helpers/fake-gtm.js')).gatewayMock());

import { publishVersion } from '../src/approval/publish.js';
import { markPendingItemsRejected } from '../src/approval/rejections.js';
import { prepareRelease, releaseHistory } from '../src/approval/release.js';
import { gtm_create_version } from '../src/mcp/tools/gtm-versions.tools.js';
import { fakeGtm, registerTestProperty, type FakeContainer } from './helpers/fake-gtm.js';
import { addEvent, ALIAS } from './helpers/release.js';

let container: FakeContainer;
let ask: ReturnType<typeof vi.fn<(question: { message: string; confirm: string }) => Promise<unknown>>>;
const publish = (id: string) => publishVersion(ALIAS, id, { ask });
const published = () => fakeGtm.callsTo('gtm_version_write.publish');

beforeEach(async () => {
  fakeGtm.reset();
  container = await registerTestProperty(ALIAS);
  ask = vi.fn(async () => ({ note: '' }));
});

describe('publicar una versión preparada', () => {
  it('pregunta mostrando qué cambia, publica esa versión y comprueba que quedó publicada', async () => {
    await addEvent(container, 'compra', { qa: true });
    const { containerVersionId } = await prepareRelease(ALIAS, { name: 'Eventos de compra' });
    const result = await publish(containerVersionId);
    expect(ask).toHaveBeenCalledTimes(1);
    const { message, confirm } = ask.mock.calls[0]![0];
    expect(message).toBe(`¿Publicar la versión ${containerVersionId} en sitio.test?\n\nTags nuevos: 1\nQA: Aprobado`);
    expect(confirm).toBe('Sí, publicar');
    expect(container.liveVersionId).toBe(containerVersionId);
    expect(published()).toHaveLength(1);
    expect(published()[0]).toMatchObject({ containerVersionId, fingerprint: container.version(containerVersionId)!.fingerprint });
    expect(result).toMatchObject({ published: { containerVersionId, name: 'Eventos de compra' }, previous: null, kind: 'prepared', isRollback: false });
    expect((await releaseHistory(ALIAS)).publications[0]).toMatchObject({ containerVersionId, origin: 'Publicada con el plugin' });
  });

  it('si la persona no confirma, o no se le puede preguntar, no publica', async () => {
    await addEvent(container, 'compra', { qa: true });
    const { containerVersionId } = await prepareRelease(ALIAS, { name: 'Eventos de compra' });
    ask.mockRejectedValue(new Error('La persona no lo confirmó'));
    await expect(publish(containerVersionId)).rejects.toThrow(/no lo confirmó/);
    expect(container.liveVersionId).toBeNull();
    expect(published()).toEqual([]);
  });

  it('si la persona rechazó el cambio después de prepararla, no pregunta ni publica', async () => {
    const { itemId } = await addEvent(container, 'compra', { qa: true });
    const { containerVersionId } = await prepareRelease(ALIAS, { name: 'Eventos de compra' });
    await markPendingItemsRejected({ propertyAlias: ALIAS, workspaceId: container.workspace().workspaceId, itemIds: [itemId] });
    await expect(publish(containerVersionId)).rejects.toThrow(/sin validar/);
    expect(ask).not.toHaveBeenCalled();
    expect(published()).toEqual([]);
  });

  it('si GTM no la deja publicada, lo dice en vez de darla por publicada', async () => {
    await addEvent(container, 'compra', { qa: true });
    const { containerVersionId } = await prepareRelease(ALIAS, { name: 'Eventos de compra' });
    vi.spyOn(container, 'publish').mockImplementation(() => undefined);
    await expect(publish(containerVersionId)).rejects.toThrow(/GTM no confirmó la publicación/);
  });
});

describe('el diálogo', () => {
  it('mide lo mismo con muchos cambios: cantidades, sin nombres', async () => {
    container.publishWorkspace('Base');
    const tag = Array.from({ length: 150 }, (_item, index) => ({ tagId: String(100 + index), name: `Tag ${index}`, type: 'html' }));
    const big = container.addVersion({ name: 'Grande', tag });
    await publish(big.containerVersionId!);
    const { message } = ask.mock.calls[0]![0];
    expect(message.split('\n')).toEqual([expect.stringMatching(/^¿Publicar la versión \d+ en sitio\.test\?$/), '', 'Tags nuevos: 150', 'QA: Sin probar']);
    expect(message).not.toContain('Tag 1');
  });

  it('muestra solo lo que pasa: modificados, eliminados y lo que queda en pausa', async () => {
    const kept = await addEvent(container, 'compra', { qa: true });
    const gone = await addEvent(container, 'registro', { qa: true });
    container.publishWorkspace('Base');
    const tags = container.workspace().tag;
    tags.find((tag) => tag.tagId === kept.tagId)!.parameter![0]!.value = 'otro';
    tags.splice(tags.findIndex((tag) => tag.tagId === gone.tagId), 1);
    await addEvent(container, 'contacto');
    await addEvent(container, 'busqueda', { qa: true });
    const { containerVersionId } = await prepareRelease(ALIAS, { name: 'Varios', allowPausingLive: true });
    await publish(containerVersionId);
    expect(ask.mock.calls[0]![0].message.split('\n').slice(2)).toEqual(['Tags nuevos: 1', 'Tags eliminados: 1', 'Tags pausados: 2', 'QA: Con pendientes']);
  });
});

describe('dos contenedores en el mismo sitio', () => {
  it('el diálogo nombra el contenedor para saber cuál se publica', async () => {
    await registerTestProperty('otra');
    container.publishWorkspace('Base');
    const other = container.addVersion({ name: 'Hecha en GTM' });
    await publish(other.containerVersionId!);
    expect(ask.mock.calls[0]![0].message.split('\n')[0]).toBe(`¿Publicar la versión ${other.containerVersionId} en sitio.test (${container.publicId})?`);
  });
});

describe('lo que nunca se publica', () => {
  it('una versión de prueba, la que ya está publicada o una que no existe', async () => {
    await addEvent(container, 'compra', { qa: true });
    const qa = await gtm_create_version(ALIAS, container.workspace().workspaceId, 'agent-qa-1');
    await expect(publish(qa.containerVersionId)).rejects.toThrow(/prueba de QA/);
    const live = container.publishWorkspace('Base');
    await expect(publish(live.containerVersionId!)).rejects.toThrow(/ya es la publicada/);
    await expect(publish('999')).rejects.toMatchObject({ code: 'GTM_NOT_FOUND' });
    expect(ask).not.toHaveBeenCalled();
    expect(published()).toEqual([]);
  });
});

describe('volver a una versión anterior o dejar otra como actual', () => {
  it('publica la anterior, avisa que es volver atrás y que el workspace no cambia', async () => {
    const first = container.publishWorkspace('Primera');
    await releaseHistory(ALIAS);
    await addEvent(container, 'compra', { qa: true });
    const second = container.publishWorkspace('Segunda');
    await releaseHistory(ALIAS);
    const workspace = structuredClone(container.workspace().tag);
    const result = await publish(first.containerVersionId!);
    const { message, confirm } = ask.mock.calls[0]![0];
    expect(message).toBe(`¿Volver a la versión ${first.containerVersionId} en sitio.test?\n\nTags eliminados: 1\nQA: Ya publicada`);
    expect(confirm).toBe('Sí, volver');
    expect(container.liveVersionId).toBe(first.containerVersionId);
    expect(container.workspace().tag).toEqual(workspace);
    expect(result).toMatchObject({ kind: 'published-before', isRollback: true, previous: { containerVersionId: second.containerVersionId } });
    expect(result.warnings.join(' ')).toContain('El workspace no cambió');
  });

  it('una versión que el plugin no conoce se puede publicar, con el aviso de que no pasó el QA', async () => {
    container.publishWorkspace('Base');
    const other = container.addVersion({ name: 'Hecha en GTM', tag: [{ tagId: '50', name: 'Ajeno', type: 'html' }] });
    const result = await publish(other.containerVersionId!);
    expect(ask.mock.calls[0]![0].message).toBe(`¿Publicar la versión ${other.containerVersionId} en sitio.test?\n\nTags nuevos: 1\nQA: Sin probar`);
    expect(result).toMatchObject({ kind: 'unknown', isRollback: false });
    expect(result.warnings.join(' ')).toContain('no pasó por el QA');
    expect(container.liveVersionId).toBe(other.containerVersionId);
  });
});
