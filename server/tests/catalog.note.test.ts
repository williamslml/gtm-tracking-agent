/** `catalog.md`: valores, lenguaje simple, una fila por evento y regeneración desde otro equipo. */
import { readFileSync, writeFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { saveCatalog } from '../src/catalog/export.js';
import { recordAgentEntity } from '../src/gtm/attribution.js';
import { saveReceivesFrom } from '../src/gtm/container-roles.js';
import { listPropertyNotes } from '../src/store/properties.js';
import { parseTable, readSection } from '../src/store/markdown.js';
import { clientPath } from '../src/store/notes.js';
import { updateState, type PendingItem } from '../src/store/state.js';
import { fakeGtm, registerTestProperty, type FakeContainer } from './helpers/fake-gtm.js';
import { addEvent, ALIAS, ga4Event } from './helpers/release.js';

vi.mock('../src/stape/gateway.js', async () => (await import('./helpers/fake-gtm.js')).gatewayMock());

let container: FakeContainer;
beforeEach(async () => {
  fakeGtm.reset();
  container = await registerTestProperty(ALIAS, { client: 'Cliente' });
});

const file = () => clientPath('Cliente', 'catalog.md');
const text = () => readFileSync(file(), 'utf8');
function rows(alias = ALIAS): Array<Record<string, string>> {
  const table = parseTable(readSection(text(), alias) ?? '');
  return (table?.rows ?? []).map((cells) => Object.fromEntries(table!.headers.map((header, i) => [header, cells[i]!])));
}
const row = (event: string, alias = ALIAS) => rows(alias).find((item) => item.Evento === event)!;
const set = (itemId: string, change: Partial<PendingItem>) =>
  updateState(
    (state) =>
      void Object.assign(
        state.pendingItems.find((item) => item.id === itemId)!,
        change
      )
  );
/** Otro equipo comparte la carpeta y GTM, pero no los datos locales. */
const otherComputer = () =>
  updateState((state) => {
    state.pendingItems = [];
    state.managedEntities = [];
    state.properties = {};
  });

describe('columnas', () => {
  it('escribe los valores que se saben, marca los ejemplos y no inventa los demás', async () => {
    const { itemId } = await addEvent(container, 'contacto', {
      qa: true,
      parameters: { canal: '{{Canal}}', zona: '{{Zona}}', moneda: 'PEN', otro: '{{Otro}}', email: '{{Correo}}' },
    });
    set(itemId, {
      parameterValues: {
        canal: { values: ['chat', 'llamada'], coverage: 'all' },
        zona: { values: ['norte', 'ana@example.com'], coverage: 'examples' },
        email: { values: ['ana@example.com'], coverage: 'examples' },
      },
    });
    await saveCatalog();
    expect(row('contacto')['Valores posibles']).toBe(
      'canal: chat, llamada\nzona: ejemplos: norte\nmoneda: PEN\notro: sin confirmar\nemail: dato personal, no se anota'
    );
    expect(text()).not.toContain('ana@example.com');
  });

  it('dice cuándo se activa en palabras simples, con la ruta y la respuesta, y enlaza el requerimiento', async () => {
    const { itemId } = await addEvent(container, 'registro', { qa: true });
    set(itemId, {
      requirementId: '2026-12-29_medir-registro-web',
      qaSpec: {
        baseUrl: 'https://sitio.test/alta?correo=ana@example.com',
        interactions: [],
        expectedEvent: 'registro',
        simulate: [{ path: '/api/alta?x=1', method: 'post', outcome: 'success' }],
      },
    });
    container.publishWorkspace();
    await saveCatalog();
    expect(row('registro')['Se activa con']).toBe(
      'Cuando el sitio avisa «registro»\nRuta: /alta\nRespuesta: POST /api/alta responde con éxito'
    );
    expect(row('registro').Requerimiento).toBe(
      '[2026-12-29_medir-registro-web](work/2026-12-29_medir-registro-web/2026-12-29_medir-registro-web.md)'
    );
  });
});

it('una columna que agregó la persona sigue con su evento al regenerar', async () => {
  container.addTag(ga4Event('compra'));
  container.addTag(ga4Event('alta'));
  container.publishWorkspace();
  await saveCatalog();
  writeFileSync(
    file(),
    text()
      .replace('| Requerimiento |', '| Requerimiento | Revisado por |')
      .replace(/^(\| compra \|.*)$/m, '$1 Rosa |')
  );
  container.addTag(ga4Event('baja'));
  container.publishWorkspace();
  await saveCatalog();
  expect(rows().map((item) => [item.Evento, item['Revisado por']])).toEqual([
    ['alta', ''],
    ['baja', ''],
    ['compra', 'Rosa'],
  ]);
});

describe('constructor y distribuidor', () => {
  it('es una sola fila con todas las plataformas', async () => {
    const other = await registerTestProperty('medicion', { client: 'Cliente' });
    saveReceivesFrom(
      listPropertyNotes().find((note) => note.alias === 'medicion')!,
      [ALIAS]
    );
    container.addTag(ga4Event('compra'));
    // Una conversión no declara el evento: el plugin la conoce porque la creó, con su nombre.
    await recordAgentEntity('medicion', 'tag', other.addTag({ name: 'compra', type: 'awct' }).tagId!);
    other.addTag(ga4Event('solo_medicion'));
    container.publishWorkspace();
    other.publishWorkspace();
    await saveCatalog();
    expect(rows().map((item) => item.Evento)).toEqual(['compra']);
    expect(row('compra').Plataforma.split(' · ')).toHaveLength(2);
    expect(rows('medicion').map((item) => item.Evento)).toEqual(['solo_medicion']);
  });
});

describe('desde otro equipo', () => {
  it('conserva eliminados, pendientes, valores, fechas y enlaces', async () => {
    const gone = await addEvent(container, 'viejo', { qa: true });
    const kept = await addEvent(container, 'compra', { qa: true, parameters: { canal: '{{Canal}}' } });
    set(kept.itemId, {
      parameterValues: { canal: { values: ['web'], coverage: 'all' } },
      requirementId: '2026-12-29_medir-compra-web',
    });
    container.publishWorkspace();
    await saveCatalog();
    container.workspace().tag.splice(
      container.workspace().tag.findIndex((tag) => tag.tagId === gone.tagId),
      1
    );
    container.publishWorkspace();
    await saveCatalog();
    await addEvent(container, 'registro', { qa: true });
    await saveCatalog();
    const before = rows();
    otherComputer();
    await saveCatalog();
    expect(row('viejo').Estado).toBe('Eliminado');
    expect(row('registro').Estado).toBe('Pendiente');
    expect(row('compra')).toEqual(before.find((item) => item.Evento === 'compra'));
  });

  it('un borrador que ya no está en el workspace sale del catálogo', async () => {
    const draft = await addEvent(container, 'registro', { qa: true });
    await saveCatalog();
    otherComputer();
    container.workspace().tag.splice(
      container.workspace().tag.findIndex((tag) => tag.tagId === draft.tagId),
      1
    );
    await saveCatalog();
    expect(rows()).toEqual([]);
  });

  it('un borrador rechazado en este equipo sale aunque siga en el workspace', async () => {
    const draft = await addEvent(container, 'registro', { qa: true });
    await saveCatalog();
    set(draft.itemId, { rejectedAt: new Date().toISOString() });
    await saveCatalog();
    expect(rows()).toEqual([]);
  });

  it('lo que estaba activo en la nota y ya no está publicado queda como Eliminado', async () => {
    const gone = await addEvent(container, 'viejo', { qa: true });
    container.publishWorkspace();
    await saveCatalog();
    otherComputer();
    container.workspace().tag.splice(
      container.workspace().tag.findIndex((tag) => tag.tagId === gone.tagId),
      1
    );
    container.publishWorkspace();
    await saveCatalog();
    expect(row('viejo').Estado).toBe('Eliminado');
  });

  it('un evento que cambió de nombre deja el anterior como Eliminado', async () => {
    const { tagId } = container.addTag(ga4Event('compra'));
    container.publishWorkspace();
    await saveCatalog();
    otherComputer();
    container.workspace().tag.find((tag) => tag.tagId === tagId)!.parameter![0]!.value = 'purchase';
    container.publishWorkspace();
    await saveCatalog();
    expect(rows().map((item) => [item.Evento, item.Estado])).toEqual([
      ['purchase', 'Activo'],
      ['compra', 'Eliminado'],
    ]);
  });

  it('lo publicado se sigue leyendo de GTM, no de la nota', async () => {
    container.addTag(ga4Event('compra'));
    container.publishWorkspace();
    await saveCatalog();
    writeFileSync(file(), text().replace('| Activo |', '| Eliminado |'));
    await saveCatalog();
    expect(row('compra').Estado).toBe('Activo');
  });
});
