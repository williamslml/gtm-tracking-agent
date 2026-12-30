/** Catálogo leído de la versión publicada, descripciones y exportación. */
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { gtm_export_catalog, saveCatalog } from '../src/catalog/export.js';
import { eventConfigFingerprint, references, testedFingerprint } from '../src/catalog/config-fingerprint.js';
import { readDescriptions, saveDescription } from '../src/catalog/descriptions.js';
import { syncPublished } from '../src/catalog/published.js';
import { recordAgentEntity } from '../src/gtm/attribution.js';
import { queryFilteredCatalog } from '../src/catalog/query.js';
import { validateCatalogEvents } from '../src/catalog/validation/service.js';
import { updatePropertyState } from '../src/store/state.js';
import { clientPath, notesRoot } from '../src/store/notes.js';
import { fakeGtm, registerTestProperty, type FakeContainer } from './helpers/fake-gtm.js';
import { addEvent, ALIAS, customEvent, ga4Event, passQa } from './helpers/release.js';

vi.mock('../src/stape/gateway.js', async () => (await import('./helpers/fake-gtm.js')).gatewayMock());

let container: FakeContainer;
beforeEach(async () => {
  fakeGtm.reset();
  container = await registerTestProperty(ALIAS, { client: 'Cliente' });
});
const names = async (filters = {}) =>
  (await queryFilteredCatalog({ propertyAlias: ALIAS, ...filters })).map((row) => row.eventName).sort();
const tag = (tagId: string) => container.workspace().tag.find((item) => item.tagId === tagId)!;
const removeTag = (tagId: string) => container.workspace().tag.splice(container.workspace().tag.indexOf(tag(tagId)), 1);

describe('eventos publicados', () => {
  it('un contenedor sin publicar solo tiene lo aprobado, como Pendiente y sin salud', async () => {
    await addEvent(container, 'compra', { qa: true });
    await addEvent(container, 'sin_probar');
    expect(await queryFilteredCatalog({ propertyAlias: ALIAS })).toMatchObject([
      {
        eventName: 'compra',
        status: 'pending',
        statusText: 'Pendiente',
        isLive: false,
        health: null,
        containerVersionId: '',
        publishedAt: null,
      },
    ]);
  });

  it('un tag del SDK muestra cada evento que envía, también el de un recorrido que vence', async () => {
    const { tagId, itemId } = await addEvent(container, 'compra', { qa: true });
    Object.assign(tag(tagId), {
      type: 'html',
      parameter: [
        {
          type: 'template',
          key: 'html',
          value:
            "<script>window.tracker.registerEvent({ name: 'compra', otherwise: { name: 'pago_sin_confirmar' } }); window.tracker.registerEvent({ name: 'abrir' });</script>",
        },
      ],
    });
    container.publishWorkspace();
    const rows = await queryFilteredCatalog({ propertyAlias: ALIAS });
    expect(rows.map((row) => [row.eventName, row.tagId, row.isLive, row.qaItemId === itemId])).toEqual([
      ['compra', tagId, true, true],
      ['pago_sin_confirmar', tagId, true, false],
      ['abrir', tagId, true, false],
    ]);
    expect(new Set(rows.map((row) => row.id)).size).toBe(3);
    // La prueba guardada es del primero: volver a validar no pisa su resultado con los otros.
    const runner = vi.fn(async () => ({
      itemId,
      sessionId: 's',
      passed: true,
      expectedEvent: 'compra',
      observedDataLayer: [],
    }));
    const { results, withoutTest } = await validateCatalogEvents(ALIAS, [tagId], {}, runner);
    expect(results.map((result) => result.eventName)).toEqual(['compra']);
    expect(withoutTest).toEqual([]);
  });

  it('muestra lo publicado, no lo que está en el workspace', async () => {
    const { tagId, itemId } = await addEvent(container, 'compra', { qa: true, parameters: { value: '{{Total}}' } });
    container.publishWorkspace();
    tag(tagId).parameter![0]!.value = 'compra_2';
    await addEvent(container, 'registro');
    const [row, ...rest] = await queryFilteredCatalog({ propertyAlias: ALIAS });
    expect(rest).toEqual([]);
    expect(row).toMatchObject({
      id: `${ALIAS}:${tagId}`,
      eventName: 'compra',
      triggerName: 'Evento compra',
      status: 'active',
      statusText: 'Activo',
      stateSince: null,
      health: 'no_data',
      containerVersionId: '1',
      managed: true,
      expectedInGa4: true,
      qaItemId: itemId,
    });
    expect(row!.triggerConditionDetail).toContain('compra');
    expect(row!.parameters.map((parameter) => parameter.name)).toContain('value');
    expect(fakeGtm.writes()).toEqual([]);
  });

  it('lee también lo que no creó el plugin, muestra lo pausado y deja fuera bases y el SDK', async () => {
    container.addTag(ga4Event('ajeno'));
    container.addTag({ ...ga4Event('en_pausa'), paused: true });
    container.addTag({
      name: 'Base',
      type: 'googtag',
      parameter: [{ type: 'template', key: 'tagId', value: 'G-ABC1234' }],
    });
    container.addTag({
      name: 'SDK de Tracking',
      type: 'html',
      parameter: [{ type: 'template', key: 'html', value: '<script>1</script>' }],
    });
    container.publishWorkspace();
    expect(await queryFilteredCatalog({ propertyAlias: ALIAS })).toMatchObject([
      { eventName: 'ajeno', status: 'active', managed: false, qaItemId: null },
      { eventName: 'en_pausa', status: 'paused', statusText: 'Pausado', paused: true, isLive: false, health: null },
    ]);
  });

  it('un evento retirado queda como Eliminado; si la versión se borró en GTM, no falla', async () => {
    const gone = await addEvent(container, 'viejo', { qa: true });
    await addEvent(container, 'compra', { qa: true });
    container.publishWorkspace();
    await syncPublished(ALIAS);
    removeTag(gone.tagId);
    container.publishWorkspace();
    expect(
      (await queryFilteredCatalog({ propertyAlias: ALIAS })).map(({ eventName, status, containerVersionId }) => [
        eventName,
        status,
        containerVersionId,
      ])
    ).toEqual([
      ['compra', 'active', '2'],
      ['viejo', 'deleted', '1'],
    ]);
    expect(await names({ status: 'active' })).toEqual(['compra']);
    expect(await names({ status: 'deleted' })).toEqual(['viejo']);
    container.versions = container.versions.filter((version) => version.containerVersionId !== '1');
    expect(await names()).toEqual(['compra']);
  });

  it('entiende el filtro anterior «removed»', async () => {
    const gone = await addEvent(container, 'viejo', { qa: true });
    container.publishWorkspace();
    await syncPublished(ALIAS);
    removeTag(gone.tagId);
    container.publishWorkspace();
    expect(await names({ status: 'removed' })).toEqual(['viejo']);
  });

  it('filtra por texto y por día completo, en la hora del equipo', async () => {
    const lateAt = new Date(2026, 8, 10, 23, 30).toISOString();
    await addEvent(container, 'Compra_Web', { qa: true });
    container.publishWorkspace();
    await syncPublished(ALIAS);
    updatePropertyState(ALIAS, (state) => void (state.publications[0]!.detectedAt = lateAt));
    expect(await names({ search: 'compra' })).toEqual(['Compra_Web']);
    expect(await names({ search: 'otra' })).toEqual([]);
    expect(await names({ sinceDate: '2026-09-10', untilDate: '2026-09-10' })).toEqual(['Compra_Web']);
    expect(await names({ sinceDate: '2026-09-11' })).toEqual([]);
    expect(await names({ untilDate: '2026-09-09' })).toEqual([]);
  });

  it('un error de GTM no se presenta como «sin eventos»', async () => {
    fakeGtm.fail('gtm_version_read.live', '500 error', 5);
    await expect(names()).rejects.toMatchObject({ code: 'GTM_API_ERROR' });
  });

  it('sin propiedad reúne las de todos los clientes', async () => {
    const other = await registerTestProperty('otro', { client: 'Otro' });
    container.addTag(ga4Event('uno'));
    other.addTag(ga4Event('dos'));
    container.publishWorkspace();
    other.publishWorkspace();
    expect((await queryFilteredCatalog({})).map((row) => [row.propertyAlias, row.eventName]).sort()).toEqual([
      ['otro', 'dos'],
      [ALIAS, 'uno'],
    ]);
  });
});

describe('estados', () => {
  const rows = async () =>
    (await queryFilteredCatalog({ propertyAlias: ALIAS })).map(({ eventName, status, stateSince, tagId }) => ({
      eventName,
      status,
      stateSince,
      tagId,
    }));
  const at = (day: string) => `${day}T10:00:00.000Z`;
  /** Publica el workspace y fija cuándo lo vio el plugin. */
  const publish = async (day: string) => {
    container.publishWorkspace();
    await seen(day);
  };
  const seen = async (day: string) => {
    await syncPublished(ALIAS);
    updatePropertyState(ALIAS, (state) => void (state.publications.at(-1)!.detectedAt = at(day)));
  };

  /** Otro tag del mismo evento, con su propio nombre y el mismo trigger, ya aprobado. */
  const addTag = async (name: string, triggerId: string) => {
    const { tagId } = container.addTag({ ...ga4Event('compra'), name, firingTriggerId: [triggerId] });
    await recordAgentEntity(ALIAS, 'tag', tagId!);
    await passQa(container, tagId!, 'compra');
    return { tagId: tagId! };
  };

  it('pausar y reactivar cambia la misma fila, con la fecha desde la que tiene el estado', async () => {
    const { tagId } = await addEvent(container, 'compra', { qa: true });
    await publish('2026-09-01');
    expect(await rows()).toEqual([{ eventName: 'compra', status: 'active', stateSince: null, tagId }]);
    tag(tagId).paused = true;
    await publish('2026-09-02');
    await publish('2026-09-03');
    expect(await rows()).toEqual([{ eventName: 'compra', status: 'paused', stateSince: at('2026-09-02'), tagId }]);
    tag(tagId).paused = false;
    await publish('2026-09-04');
    expect(await rows()).toEqual([{ eventName: 'compra', status: 'active', stateSince: at('2026-09-04'), tagId }]);
  });

  it('volver a una versión anterior deja Eliminado, aunque el workspace conserve el cambio aprobado', async () => {
    await addEvent(container, 'compra', { qa: true });
    await publish('2026-09-01');
    const { tagId } = await addEvent(container, 'registro', { qa: true });
    await publish('2026-09-02');
    container.publish('1');
    await seen('2026-09-03');
    expect((await rows()).find((row) => row.eventName === 'registro')).toEqual({
      eventName: 'registro',
      status: 'deleted',
      stateSince: at('2026-09-03'),
      tagId,
    });
  });

  it('un cambio aprobado sin publicar es Pendiente y la fila muestra lo publicado', async () => {
    const { tagId } = await addEvent(container, 'compra', { qa: true });
    await publish('2026-09-01');
    tag(tagId).parameter![0]!.value = 'compra_2';
    expect(await rows()).toMatchObject([{ eventName: 'compra', status: 'active' }]);
    await passQa(container, tagId, 'compra_2');
    const [row, ...rest] = await queryFilteredCatalog({ propertyAlias: ALIAS });
    expect(rest).toEqual([]);
    expect(row).toMatchObject({
      eventName: 'compra',
      status: 'pending',
      isLive: true,
      health: 'no_data',
      containerVersionId: '1',
    });
    expect(row!.stateSince).not.toBeNull();
    // Si después cambia sin volver a probarse, lo aprobado ya no está en el borrador.
    tag(tagId).parameter![0]!.value = 'compra_3';
    expect(await rows()).toMatchObject([{ eventName: 'compra', status: 'active' }]);
  });

  it('al renombrar, el nombre anterior queda Eliminado y el nuevo Activo', async () => {
    const { tagId } = await addEvent(container, 'compra', { qa: true });
    await publish('2026-09-01');
    tag(tagId).parameter![0]!.value = 'purchase';
    await publish('2026-09-02');
    const found = await queryFilteredCatalog({ propertyAlias: ALIAS });
    expect(found.map(({ eventName, status, stateSince }) => [eventName, status, stateSince])).toEqual([
      ['purchase', 'active', at('2026-09-02')],
      ['compra', 'deleted', at('2026-09-02')],
    ]);
    expect(new Set(found.map((row) => row.id)).size).toBe(2);
  });

  it('con varios tags está Activo si alguno lo está, y quitar uno no lo da por eliminado', async () => {
    const first = await addEvent(container, 'compra', { qa: true });
    const second = await addTag('Otra compra', first.triggerId);
    await publish('2026-09-01');
    tag(second.tagId).paused = true;
    await publish('2026-09-02');
    expect(
      (await queryFilteredCatalog({ propertyAlias: ALIAS })).map(({ tagId, status, paused }) => [tagId, status, paused])
    ).toEqual([
      [first.tagId, 'active', false],
      [second.tagId, 'active', true],
    ]);
    removeTag(first.tagId);
    await publish('2026-09-03');
    expect(await rows()).toMatchObject([{ eventName: 'compra', status: 'paused', tagId: second.tagId }]);
  });

  it('un evento eliminado que se vuelve a crear no duplica la fila', async () => {
    const old = await addEvent(container, 'compra', { qa: true });
    await publish('2026-09-01');
    removeTag(old.tagId);
    await publish('2026-09-02');
    const again = await addTag('Compra nueva', old.triggerId);
    expect(await rows()).toMatchObject([{ eventName: 'compra', status: 'pending', tagId: again.tagId }]);
    await publish('2026-09-03');
    expect(await rows()).toMatchObject([
      { eventName: 'compra', status: 'active', stateSince: at('2026-09-03'), tagId: again.tagId },
    ]);
  });
});

describe('huella de la configuración', () => {
  const content = {
    tag: [{ tagId: '1', ...ga4Event('compra'), firingTriggerId: ['2'] }],
    trigger: [{ triggerId: '2', ...customEvent('compra') }],
  };

  it('ignora nombre, huella de GTM y orden de las claves; nota cualquier cambio real', () => {
    const base = testedFingerprint(content, '1');
    const reordered = {
      firingTriggerId: ['2'],
      parameter: content.tag[0]!.parameter,
      type: 'gaawe',
      name: 'Otro',
      fingerprint: '9',
      path: 'x',
      tagId: '1',
    };
    expect(testedFingerprint({ ...content, tag: [reordered] }, '1')).toBe(base);
    expect(testedFingerprint({ ...content, trigger: [{ triggerId: '2', ...customEvent('otro') }] }, '1')).not.toBe(
      base
    );
    expect(testedFingerprint(content, '99')).toBeNull();
  });

  it.each([
    ['de la galería', 'cvt_ABC12', { templateId: '7', galleryReference: { galleryTemplateId: 'ABC12' } }],
    ['propia', 'cvt_500_7', { templateId: '7' }],
  ])('cambia si se edita la plantilla %s que usa el tag, y no con otra plantilla', (_kind, type, template) => {
    const of = (code: string, other = 'x') =>
      testedFingerprint(
        {
          tag: [{ tagId: '1', type }],
          customTemplate: [
            { templateId: '8', templateData: other },
            { ...template, templateData: code },
          ],
        },
        '1'
      );
    expect(of('a\r\nb')).toBe(of('a\nb'));
    expect(of('a', 'y')).toBe(of('a'));
    expect(of('b')).not.toBe(of('a'));
    expect(eventConfigFingerprint({ type: 'a' }, undefined)).not.toBe(eventConfigFingerprint({ type: 'b' }, undefined));
  });

  it('cambia si se edita la plantilla de una variable o un tag de su secuencia', () => {
    const of = (code: string, setup = 'a') =>
      testedFingerprint(
        {
          tag: [
            { tagId: '1', parameter: [{ value: '{{A}}' }], setupTag: [{ tagName: 'Antes' }] },
            { tagId: '2', name: 'Antes', type: 'html', parameter: [{ key: 'html', value: setup }] },
          ],
          variable: [{ name: 'A', type: 'cvt_500_7' }],
          customTemplate: [{ templateId: '7', templateData: code }],
        },
        '1'
      );
    expect(of('a')).toBe(of('a'));
    expect(of('b')).not.toBe(of('a'));
    expect(of('a', 'b')).not.toBe(of('a'));
  });

  describe('secuencias y variables programadas', () => {
    const inSequence = (change: { nested?: string; variable?: object } = {}) => ({
      tag: [
        {
          tagId: '1',
          type: 'gaawe',
          parameter: [
            { key: 'eventName', value: 'compra' },
            { key: 'x', value: '{{A}}' },
          ],
          firingTriggerId: ['5'],
          setupTag: [{ tagName: 'Antes' }],
        },
        {
          tagId: '2',
          name: 'Antes',
          type: 'html',
          parameter: [{ key: 'html', value: '{{B}}' }],
          ...(change.nested ? { setupTag: [{ tagName: 'Primero' }] } : {}),
        },
        {
          tagId: '3',
          name: 'Primero',
          type: 'html',
          parameter: [{ key: 'html', value: change.nested }],
          setupTag: [{ tagName: 'Antes' }],
        },
      ],
      trigger: [{ triggerId: '5', type: 'click' }],
      variable: [
        { name: 'A', type: 'v', parameter: [{ key: 'name', value: 'a' }], ...change.variable },
        { name: 'B', type: 'c', parameter: [{ key: 'value', value: 'b' }] },
      ],
    });
    const of = (change?: Parameters<typeof inSequence>[0]) => testedFingerprint(inSequence(change), '1');

    it('lo ya aprobado sin nada de eso conserva su huella', () => {
      const today = 'af114ea6bda2a71ad5df785720a0aab146b94cd5ce39d059762e4f6909e48ae0';
      expect(of()).toBe(today);
      expect(of({ variable: { enablingTriggerId: [], disablingTriggerId: null, scheduleEndMs: undefined } })).toBe(
        today
      );
    });

    it('cambia si se edita el tag que llama otro de la secuencia, aunque se llamen en círculo', () => {
      expect(of({ nested: 'uno' })).toBe(of({ nested: 'uno' }));
      expect(of({ nested: 'dos' })).not.toBe(of({ nested: 'uno' }));
    });

    it.each([
      [{ scheduleStartMs: '1' }],
      [{ scheduleEndMs: '1' }],
      [{ enablingTriggerId: ['5'] }],
      [{ disablingTriggerId: ['5'] }],
    ])('cambia si la variable queda con %j', (variable) => expect(of({ variable })).not.toBe(of()));
  });

  it('encuentra variables con comillas o barras en el nombre, y no se cuelga si se citan en círculo', () => {
    expect(references({ value: '{{Con "comillas"}} {{a\\b}}' })).toEqual(['Con "comillas"', 'a\\b']);
    const loop = [
      { name: 'A', type: 'v', parameter: [{ value: '{{B}}' }] },
      { name: 'B', type: 'v', parameter: [{ value: '{{A}}' }] },
    ];
    expect(testedFingerprint({ tag: [{ tagId: '1', parameter: [{ value: '{{A}}' }] }], variable: loop }, '1')).toMatch(
      /^[0-9a-f]{64}$/
    );
  });
});

describe('descripciones', () => {
  it('se guardan en la nota del cliente, conservan lo escrito a mano y aparecen en el catálogo', async () => {
    container.addTag(ga4Event('compra', { value: '{{Total}}' }));
    container.publishWorkspace();
    expect(await names({ missingDescription: true })).toEqual(['compra']);
    saveDescription('Cliente', ALIAS, 'compra', 'value', 'Total | con IGV');
    const file = clientPath('Cliente', 'parameters.md');
    writeFileSync(file, `${readFileSync(file, 'utf8')}\n## Apuntes\n\nNo borrar\n`);
    saveDescription('Cliente', ALIAS, 'compra', 'currency', 'Moneda');
    saveDescription('Cliente', ALIAS, 'compra', 'value', 'Total final');
    expect(readFileSync(file, 'utf8')).toContain('## Apuntes\n\nNo borrar');
    expect([...readDescriptions('Cliente', ALIAS)]).toEqual([
      ['compra\ncurrency', 'Moneda'],
      ['compra\nvalue', 'Total final'],
    ]);
    const [row] = await queryFilteredCatalog({ propertyAlias: ALIAS });
    expect(row!.parameters.find((parameter) => parameter.name === 'value')?.description).toBe('Total final');
  });
});

describe('catálogo completo y exportación', () => {
  const inventory = () => readFileSync(clientPath('Cliente', 'catalog.md'), 'utf8');
  beforeEach(async () => {
    await addEvent(container, 'compra', { parameters: { currency: 'PEN' } });
    container.addTag({ ...ga4Event('registro'), name: 'Aviso a ana@example.com | x\n## Otra' });
    container.publishWorkspace();
  });

  it('guarda todos los eventos con lo que miden, cuándo se activan y sus datos', async () => {
    saveDescription('Cliente', ALIAS, 'compra', 'currency', 'Moneda del pedido');
    expect(await saveCatalog(ALIAS)).toEqual({
      files: [clientPath('Cliente', 'catalog.md')],
      events: 2,
      notUpdated: [],
    });
    const text = inventory();
    expect(text).toMatch(
      /\| compra \|.*\| GA4.*Cuando el sitio avisa «compra».*currency: Moneda del pedido.*PEN.*\| Activo \| {2}\| Sin datos \| \d+ \|/
    );
    expect(text).toContain('| registro |');
    // Los nombres vienen de GTM: no agregan secciones ni muestran correos.
    expect(text.match(/^## .+$/gm)).toEqual([`## ${ALIAS}`]);
    expect(text).not.toContain('ana@example.com');
  });

  it('al actualizar reescribe la tabla, conserva lo que escribió la persona y marca lo eliminado', async () => {
    await saveCatalog();
    appendFileSync(clientPath('Cliente', 'catalog.md'), '\nNota de Ana.\n');
    container.workspace().tag.splice(1, 1);
    container.addTag(ga4Event('contacto'));
    container.publishWorkspace();
    expect((await saveCatalog()).events).toBe(2);
    const text = inventory();
    expect(text).toContain('Nota de Ana.');
    expect(text).toMatch(/\| contacto \|.*\| Activo \|/);
    expect(text).toMatch(/\| registro \|.*\| Eliminado \| \d{4}-\d{2}-\d{2} \|/);
  });

  it('si una propiedad no se puede leer, lo dice y conserva su tabla', async () => {
    await saveCatalog();
    const before = inventory();
    const second = await registerTestProperty('otra', { client: 'Cliente' });
    second.publishWorkspace();
    fakeGtm.fail('gtm_version_read.live', '403 Forbidden');
    expect((await saveCatalog()).notUpdated).toMatchObject([{ propertyAlias: ALIAS }]);
    expect(inventory()).toContain('## otra');
    expect(inventory()).toContain(before.slice(before.indexOf(`## ${ALIAS}`)).trim());
  });

  it('la exportación lleva solo lo que pasa el filtro', async () => {
    const { files, events } = await gtm_export_catalog({ propertyAlias: ALIAS, search: 'compra' });
    const file = files[0]!;
    expect(events).toBe(1);
    expect(readFileSync(file, 'utf8')).toContain('| compra |');
    expect(readFileSync(file, 'utf8')).not.toContain('registro');
  });

  it('la exportación de todos deja un informe en cada cliente y ninguno común', async () => {
    await registerTestProperty('ajena', { client: 'Otro' }).then((container) => container.publishWorkspace());
    const { files } = await gtm_export_catalog({});
    expect(files.map((file) => dirname(file)).sort()).toEqual([
      join(notesRoot(), 'Cliente', 'reports'),
      join(notesRoot(), 'Otro', 'reports'),
    ]);
    expect(
      readFileSync(
        files.find((file) => file.includes('Otro'))!,
        'utf8'
      )
    ).not.toContain('| compra |');
    expect(existsSync(join(notesRoot(), '_reports'))).toBe(false);
  });

  it('en la carpeta de notas todo es .md', async () => {
    await saveCatalog();
    await gtm_export_catalog({});
    saveDescription('Cliente', ALIAS, 'compra', 'currency', 'Moneda');
    const files = readdirSync(notesRoot(), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
    expect(files.length).toBeGreaterThan(3);
    expect(files.filter((entry) => !entry.name.endsWith('.md'))).toEqual([]);
  });
});
