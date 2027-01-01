/** Publicar una versión o volver a una anterior: solo con la confirmación de la persona. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/stape/gateway.js', async () => (await import('./helpers/fake-gtm.js')).gatewayMock());

import { publishVersions } from '../src/approval/publish.js';
import { markPendingItemsRejected } from '../src/approval/rejections.js';
import { prepareRelease, releaseHistory } from '../src/approval/release.js';
import * as state from '../src/store/state.js';
import { gtm_create_version } from '../src/mcp/tools/gtm-versions.tools.js';
import { fakeGtm, registerTestProperty, type FakeContainer } from './helpers/fake-gtm.js';
import { recordAgentEntity } from '../src/gtm/attribution.js';
import { addEvent, ALIAS, customEvent } from './helpers/release.js';

let container: FakeContainer;
let ask: ReturnType<typeof vi.fn<(question: { message: string; confirm?: string }) => Promise<unknown>>>;
const publish = (id: string) => publishVersions([{ propertyAlias: ALIAS, containerVersionId: id }], { ask });
const head = (container: FakeContainer, id: string) => `sitio.test · ${container.publicId} · versión ${id}`;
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
    expect(message).toBe(
      `¿Publicar la versión ${containerVersionId} en sitio.test?\n\n${head(container, containerVersionId)}\nAgrega: GA4 compra\nDestinos nuevos: G-ABC1234\nQA: Aprobado`
    );
    expect(confirm).toBe('Sí, publicar');
    expect(container.liveVersionId).toBe(containerVersionId);
    expect(published()).toHaveLength(1);
    expect(published()[0]).toMatchObject({
      containerVersionId,
      fingerprint: container.version(containerVersionId)!.fingerprint,
    });
    expect(result).toMatchObject({
      published: [
        { containerVersionId, name: 'Eventos de compra', previous: null, kind: 'prepared', isRollback: false },
      ],
      failed: null,
      excluded: [],
      notAttempted: [],
    });
    expect((await releaseHistory(ALIAS)).publications[0]).toMatchObject({
      containerVersionId,
      origin: 'Publicada con el plugin',
    });
  });

  it('dice qué se renombra, y lo dice cuando no cambia ningún tag', async () => {
    await addEvent(container, 'compra', { qa: true });
    container.publishWorkspace();
    await publish((await prepareRelease(ALIAS, { name: 'Sin cambios' })).containerVersionId);
    expect(ask.mock.calls[0]![0].message).toContain('No cambia ningún tag.\nQA: No hay eventos que probar');
    container.findTag('GA4 compra')!.name = 'Compra web';
    await publish((await prepareRelease(ALIAS, { name: 'Nombre nuevo' })).containerVersionId);
    expect(ask.mock.calls[1]![0].message).toContain('Renombra: GA4 compra → Compra web');
  });

  it('no da por aprobado lo que nadie probó: solo un trigger o el tag que vincula conversiones', async () => {
    await addEvent(container, 'compra', { qa: true });
    container.publishWorkspace();
    const trigger = container.addTrigger(customEvent('nuevo'));
    await recordAgentEntity(ALIAS, 'trigger', trigger.triggerId!);
    await publish((await prepareRelease(ALIAS, { name: 'Solo un trigger' })).containerVersionId);
    expect(ask.mock.calls[0]![0].message).toMatch(/También cambia: Evento nuevo\nQA: No hay eventos que probar$/);
    const linker = container.addTag({ name: 'Vinculación', type: 'gclidw', parameter: [] });
    await recordAgentEntity(ALIAS, 'tag', linker.tagId!);
    await publish((await prepareRelease(ALIAS, { name: 'Vinculación' })).containerVersionId);
    expect(ask.mock.calls[1]![0].message).toMatch(/Agrega: Vinculación\n[^]*QA: No hay eventos que probar$/);
  });

  it('si la persona no confirma, o no se le puede preguntar, no publica', async () => {
    await addEvent(container, 'compra', { qa: true });
    const { containerVersionId } = await prepareRelease(ALIAS, { name: 'Eventos de compra' });
    ask.mockRejectedValue(new Error('La persona no lo confirmó'));
    await expect(publish(containerVersionId)).rejects.toThrow(/no lo confirmó/);
    expect(container.liveVersionId).toBeNull();
    expect(published()).toEqual([]);
  });

  it('si la aprobación se pierde con el diálogo abierto, no publica', async () => {
    const { itemId } = await addEvent(container, 'compra', { qa: true });
    const { containerVersionId } = await prepareRelease(ALIAS, { name: 'Eventos de compra' });
    ask.mockImplementation(() =>
      markPendingItemsRejected({
        propertyAlias: ALIAS,
        workspaceId: container.workspace().workspaceId,
        itemIds: [itemId],
      })
    );
    const result = await publish(containerVersionId);
    expect(result.failed).toMatchObject({ reason: expect.stringContaining('sin validar'), unconfirmed: false });
    expect(published()).toEqual([]);
  });

  it('si se cancela con el diálogo abierto, aunque llegue una respuesta, no publica', async () => {
    container.addVersion({ name: 'v1' });
    const controller = new AbortController();
    ask.mockImplementation(async () => controller.abort());
    await expect(
      publishVersions([{ propertyAlias: ALIAS, containerVersionId: '1' }], {
        ask,
        operation: { signal: controller.signal },
      })
    ).rejects.toThrow();
    expect(published()).toEqual([]);
  });

  it('sin la huella de la versión no se puede saber si cambió: no pregunta ni publica', async () => {
    container.addVersion({ name: 'v1' }).fingerprint = undefined;
    await expect(publish('1')).rejects.toThrow(/comprobar que la versión no cambió/);
    expect(ask).not.toHaveBeenCalled();
    expect(published()).toEqual([]);
  });

  it('si la persona rechazó el cambio después de prepararla, no pregunta ni publica', async () => {
    const { itemId } = await addEvent(container, 'compra', { qa: true });
    const { containerVersionId } = await prepareRelease(ALIAS, { name: 'Eventos de compra' });
    await markPendingItemsRejected({
      propertyAlias: ALIAS,
      workspaceId: container.workspace().workspaceId,
      itemIds: [itemId],
    });
    await expect(publish(containerVersionId)).rejects.toThrow(/sin validar/);
    expect(ask).not.toHaveBeenCalled();
    expect(published()).toEqual([]);
  });

  it('si GTM no la deja publicada, lo dice en vez de darla por publicada', async () => {
    await addEvent(container, 'compra', { qa: true });
    const { containerVersionId } = await prepareRelease(ALIAS, { name: 'Eventos de compra' });
    vi.spyOn(container, 'publish').mockImplementation(() => undefined);
    expect(await publish(containerVersionId)).toMatchObject({
      published: [],
      failed: {
        containerVersionId,
        reason: expect.stringMatching(/GTM no confirmó la publicación/),
        unconfirmed: false,
      },
    });
  });

  it('si no hubo respuesta, no asegura que no se publicó: puede terminar después', async () => {
    await addEvent(container, 'compra', { qa: true });
    const { containerVersionId } = await prepareRelease(ALIAS, { name: 'Eventos de compra' });
    fakeGtm.fail('gtm_version_write.publish', '503 The service is currently unavailable');
    expect(await publish(containerVersionId)).toMatchObject({
      published: [],
      failed: {
        reason: expect.stringMatching(/no se sabe si .* Por ahora sigue sin nada publicado/),
        unconfirmed: true,
      },
    });
    fakeGtm.fail('gtm_version_write.publish', '403 Forbidden');
    expect(await publish(containerVersionId)).toMatchObject({ failed: { unconfirmed: false } });
    expect(published()).toHaveLength(2);
  });
});

describe('el diálogo', () => {
  it('con muchos cambios muestra 5 nombres por línea y cuántos faltan', async () => {
    container.publishWorkspace('Base');
    const tag = Array.from({ length: 150 }, (_item, index) => ({
      tagId: String(100 + index),
      name: `Tag ${index}`,
      type: 'html',
    }));
    const big = container.addVersion({ name: 'Grande', tag });
    await publish(big.containerVersionId!);
    expect(ask.mock.calls[0]![0].message.split('\n').slice(3)).toEqual([
      'Agrega: Tag 0, Tag 1, Tag 2, Tag 3, Tag 4 y 145 más',
      'QA: Sin probar',
    ]);
  });

  it('un nombre de GTM no agrega líneas, y un destino nuevo se muestra con su ID', async () => {
    container.publishWorkspace('Base');
    const tag = [
      {
        tagId: '7',
        name: 'Ajeno\nQA: Aprobado',
        type: 'gaawe',
        parameter: [{ type: 'template', key: 'measurementIdOverride', value: 'G-OTRO1234' }],
      },
    ];
    const other = container.addVersion({ name: 'Hecha en GTM', tag });
    await publish(other.containerVersionId!);
    expect(ask.mock.calls[0]![0].message.split('\n').slice(3)).toEqual([
      'Agrega: Ajeno QA: Aprobado',
      'Destinos nuevos: G-OTRO1234',
      'QA: Sin probar',
    ]);
  });

  it('muestra solo lo que pasa: lo que se quita y lo que deja de medir', async () => {
    const kept = await addEvent(container, 'compra', { qa: true });
    const gone = await addEvent(container, 'registro', { qa: true });
    container.publishWorkspace('Base');
    const tags = container.workspace().tag;
    tags.find((tag) => tag.tagId === kept.tagId)!.parameter![0]!.value = 'otro';
    tags.splice(
      tags.findIndex((tag) => tag.tagId === gone.tagId),
      1
    );
    await addEvent(container, 'contacto');
    await addEvent(container, 'busqueda', { qa: true });
    const { containerVersionId } = await prepareRelease(ALIAS, { name: 'Varios', allowPausingLive: true });
    await publish(containerVersionId);
    expect(ask.mock.calls[0]![0].message.split('\n').slice(3)).toEqual([
      'Agrega: GA4 busqueda',
      'Quita: GA4 registro',
      'Queda en pausa: GA4 contacto',
      'Deja de medir: GA4 registro, GA4 compra',
      'QA: Con pendientes',
    ]);
  });

  it('dice qué triggers y variables se quitan, y no los da por aprobados', async () => {
    const trigger = container.addTrigger({ name: 'Clic ajeno', type: 'click' });
    const variable = container.addVariable({ name: 'Dato ajeno', type: 'v' });
    await addEvent(container, 'compra', { qa: true });
    container.publishWorkspace('Base');
    const workspace = container.workspace();
    workspace.trigger = workspace.trigger.filter((item) => item.triggerId !== trigger.triggerId);
    workspace.variable = workspace.variable.filter((item) => item.variableId !== variable.variableId);
    await publish((await prepareRelease(ALIAS, { name: 'Limpieza' })).containerVersionId);
    expect(ask.mock.calls[0]![0].message.split('\n').slice(3)).toEqual([
      'También cambia: se quita Clic ajeno, se quita Dato ajeno',
      'QA: Con pendientes',
    ]);
  });

  it('lista todo lo que deja de medir, aunque sea mucho: es el único aviso', async () => {
    const names = Array.from({ length: 24 }, (_, index) => `evento${index}`);
    for (const name of names) await addEvent(container, name, { qa: true });
    container.publishWorkspace('Base');
    container.workspace().tag.splice(0);
    const { containerVersionId } = await prepareRelease(ALIAS, { name: 'Limpieza', allowPausingLive: true });
    await publish(containerVersionId);
    const line = ask.mock.calls[0]![0].message.split('\n').find((row) => row.startsWith('Deja de medir'))!;
    for (const name of names) expect(line).toContain(`GA4 ${name}`);
    expect(line).not.toContain(' más');
  });
});

describe('varias versiones', () => {
  let second: FakeContainer;
  const prepare = async (alias: string, target: FakeContainer) => {
    target.publishWorkspace('Base');
    return target.addVersion({ name: `Nueva de ${alias}`, tag: [{ tagId: '90', name: `Tag ${alias}`, type: 'html' }] })
      .containerVersionId!;
  };
  const both = async () => [
    { propertyAlias: ALIAS, containerVersionId: await prepare(ALIAS, container) },
    { propertyAlias: 'otra', containerVersionId: await prepare('otra', second) },
  ];

  beforeEach(async () => {
    second = await registerTestProperty('otra');
  });

  it('un solo diálogo con las dos, y se publican en orden', async () => {
    const versions = await both();
    const result = await publishVersions(versions, { ask });
    expect(ask).toHaveBeenCalledTimes(1);
    const { message, confirm } = ask.mock.calls[0]![0];
    expect(message).toMatch(/^¿Publicar 2 versiones\?/);
    expect(message).toContain(container.publicId);
    expect(message).toContain(second.publicId);
    expect(confirm).toBe('Sí, publicar todo');
    expect(published().map((item) => item.containerId)).toEqual([container.containerId, second.containerId]);
    expect(result.published.map((item) => item.propertyAlias)).toEqual([ALIAS, 'otra']);
  });

  it('cancelar no publica ninguna', async () => {
    const versions = await both();
    ask.mockRejectedValue(new Error('La persona no lo confirmó'));
    await expect(publishVersions(versions, { ask })).rejects.toThrow(/no lo confirmó/);
    expect(published()).toEqual([]);
  });

  it('si una falla, se detiene y dice cuáles quedaron', async () => {
    const versions = await both();
    vi.spyOn(container, 'publish').mockImplementation(() => undefined);
    const result = await publishVersions(versions, { ask });
    expect(result).toMatchObject({
      published: [],
      failed: { propertyAlias: ALIAS },
      notAttempted: [{ propertyAlias: 'otra' }],
    });
    expect(published()).toHaveLength(1);
    expect(second.liveVersionId).not.toBe(versions[1]!.containerVersionId);
  });

  it('una versión de prueba queda fuera, se dice en el diálogo y las demás salen', async () => {
    const versions = await both();
    await addEvent(second, 'compra', { qa: true });
    const qa = second.addVersion({ name: 'agent-qa-1', tag: [] });
    const result = await publishVersions(
      [versions[0]!, { propertyAlias: 'otra', containerVersionId: qa.containerVersionId! }],
      { ask }
    );
    expect(ask.mock.calls[0]![0].message).toMatch(/No se publica .*solo para probar/);
    expect(result).toMatchObject({ published: [{ propertyAlias: ALIAS }], excluded: [{ propertyAlias: 'otra' }] });
    expect(published()).toHaveLength(1);
  });

  it('lo publicado cambió mientras confirmaba: no publica esa', async () => {
    const versions = await both();
    ask.mockImplementation(async () => {
      container.publishWorkspace('Por fuera');
      return { note: '' };
    });
    const result = await publishVersions(versions, { ask });
    expect(result.failed).toMatchObject({
      propertyAlias: ALIAS,
      reason: expect.stringMatching(/cambió mientras confirmabas/),
    });
    expect(published()).toEqual([]);
  });

  it('ni una vuelta atrás mezclada ni dos del mismo contenedor', async () => {
    const [first, other] = await both();
    const old = container.liveVersionId!;
    container.publishWorkspace('Otra más');
    await expect(publishVersions([{ propertyAlias: ALIAS, containerVersionId: old }, other!], { ask })).rejects.toThrow(
      /de una en una/
    );
    await expect(
      publishVersions([first!, { propertyAlias: ALIAS, containerVersionId: '999' }], { ask })
    ).rejects.toThrow(/mismo contenedor/);
    expect(ask).not.toHaveBeenCalled();
    expect(published()).toEqual([]);
  });
});

describe('dos contenedores en el mismo sitio', () => {
  it('el diálogo nombra el contenedor para saber cuál se publica', async () => {
    await registerTestProperty('otra');
    container.publishWorkspace('Base');
    const other = container.addVersion({ name: 'Hecha en GTM' });
    await publish(other.containerVersionId!);
    expect(ask.mock.calls[0]![0].message.split('\n')[0]).toBe(
      `¿Publicar la versión ${other.containerVersionId} en sitio.test (${container.publicId})?`
    );
  });
});

describe('lo que nunca se publica', () => {
  it('una versión de prueba, la que ya está publicada o una que no existe', async () => {
    await addEvent(container, 'compra', { qa: true });
    const qa = await gtm_create_version(ALIAS, container.workspace().workspaceId, 'agent-qa-1');
    await expect(publish(qa.containerVersionId)).rejects.toThrow(/solo para probar/);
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
    expect(message).toBe(
      `¿Volver a la versión ${first.containerVersionId} en sitio.test?\n\n${head(container, first.containerVersionId!)}\nQuita: GA4 compra\nDeja de medir: GA4 compra\nTambién cambia: se quita Evento compra\nQA: Ya publicada`
    );
    expect(confirm).toBe('Sí, volver');
    expect(container.liveVersionId).toBe(first.containerVersionId);
    expect(container.workspace().tag).toEqual(workspace);
    expect(result.published).toMatchObject([
      { kind: 'published-before', isRollback: true, previous: { containerVersionId: second.containerVersionId } },
    ]);
    expect(result.warnings.join(' ')).toContain('El workspace no cambió');
  });

  it('una versión que el plugin no conoce se puede publicar, con el aviso de que no pasó el QA', async () => {
    container.publishWorkspace('Base');
    const other = container.addVersion({ name: 'Hecha en GTM', tag: [{ tagId: '50', name: 'Ajeno', type: 'html' }] });
    const result = await publish(other.containerVersionId!);
    expect(ask.mock.calls[0]![0].message).toBe(
      `¿Publicar la versión ${other.containerVersionId} en sitio.test?\n\n${head(container, other.containerVersionId!)}\nAgrega: Ajeno\nQA: Sin probar`
    );
    expect(result.published).toMatchObject([{ kind: 'unknown', isRollback: false }]);
    expect(result.warnings.join(' ')).toContain('no pasó por el QA');
    expect(container.liveVersionId).toBe(other.containerVersionId);
  });
});

describe('lo que no puede esconderse', () => {
  it('si no se puede anotar el historial, igual dice que quedó publicada', async () => {
    container.publishWorkspace('Base');
    const { containerVersionId } = container.addVersion({
      name: 'Nueva',
      tag: [{ tagId: '90', name: 'Tag', type: 'html' }],
    });
    const update = state.updatePropertyState;
    let isPublished = false;
    vi.spyOn(state, 'updatePropertyState').mockImplementation((alias, change) => {
      if (isPublished && new Error().stack?.includes('publishOne') && !new Error().stack?.includes('syncPublished'))
        throw new Error('disco lleno');
      return update(alias, change);
    });
    ask.mockImplementation(async () => {
      isPublished = true;
      return { note: '' };
    });
    const result = await publish(containerVersionId!);
    expect(result.published).toHaveLength(1);
    expect(result.warnings).toContainEqual(expect.stringMatching(/no se pudo anotar/));
  });

  it('una constante publicada que ningún tag usaba cuenta como destino nuevo', async () => {
    container.workspace().variable.push({
      variableId: '5',
      name: 'ID',
      type: 'c',
      parameter: [{ type: 'template', key: 'value', value: 'G-OTRO1234' }],
    });
    container.publishWorkspace('Base');
    const tag = [
      {
        tagId: '7',
        name: 'Envío',
        type: 'gaawe',
        parameter: [{ type: 'template', key: 'measurementIdOverride', value: '{{ID}}' }],
      },
    ];
    const version = container.addVersion({ name: 'Usa la constante', tag, variable: container.workspace().variable });
    await publish(version.containerVersionId!);
    expect(ask.mock.calls[0]![0].message).toContain('Destinos nuevos: G-OTRO1234');
  });

  it('una propiedad que no está conectada queda fuera y las demás salen', async () => {
    container.publishWorkspace('Base');
    const { containerVersionId } = container.addVersion({
      name: 'Nueva',
      tag: [{ tagId: '90', name: 'Tag', type: 'html' }],
    });
    const result = await publishVersions(
      [
        { propertyAlias: ALIAS, containerVersionId: containerVersionId! },
        { propertyAlias: 'no-existe', containerVersionId: '3' },
      ],
      { ask }
    );
    expect(ask.mock.calls[0]![0].message).toContain('No se publica no-existe');
    expect(result).toMatchObject({ published: [{ propertyAlias: ALIAS }], excluded: [{ propertyAlias: 'no-existe' }] });
  });
});
