/** Catálogo leído de la versión publicada, descripciones y exportación. */
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { gtm_export_catalog, saveCatalog } from '../src/catalog/export.js';
import { eventConfigFingerprint, references, testedFingerprint } from '../src/catalog/config-fingerprint.js';
import { readDescriptions, saveDescription } from '../src/catalog/descriptions.js';
import { syncPublished } from '../src/catalog/published.js';
import { queryFilteredCatalog } from '../src/catalog/query.js';
import { updatePropertyState } from '../src/store/state.js';
import { clientPath, notesRoot } from '../src/store/notes.js';
import { fakeGtm, registerTestProperty, type FakeContainer } from './helpers/fake-gtm.js';
import { addEvent, ALIAS, customEvent, ga4Event } from './helpers/release.js';

vi.mock('../src/stape/gateway.js', async () => (await import('./helpers/fake-gtm.js')).gatewayMock());

let container: FakeContainer;
beforeEach(async () => {
  fakeGtm.reset();
  container = await registerTestProperty(ALIAS, { client: 'Cliente' });
});
const names = async (filters = {}) => (await queryFilteredCatalog({ propertyAlias: ALIAS, ...filters })).map((row) => row.eventName).sort();
const tag = (tagId: string) => container.workspace().tag.find((item) => item.tagId === tagId)!;
const removeTag = (tagId: string) => container.workspace().tag.splice(container.workspace().tag.indexOf(tag(tagId)), 1);

describe('eventos publicados', () => {
  it('un contenedor sin publicar no tiene eventos', async () => {
    await addEvent(container, 'compra', { qa: true });
    expect(await names()).toEqual([]);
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
      containerVersionId: '1',
      managed: true,
      expectedInGa4: true,
      qaItemId: itemId,
    });
    expect(row!.triggerConditionDetail).toContain('compra');
    expect(row!.parameters.map((parameter) => parameter.name)).toContain('value');
    expect(fakeGtm.writes()).toEqual([]);
  });

  it('lee también lo que no creó el plugin y deja fuera pausas, bases y el SDK', async () => {
    container.addTag(ga4Event('ajeno'));
    container.addTag({ ...ga4Event('en_pausa'), paused: true });
    container.addTag({ name: 'Base', type: 'googtag', parameter: [{ type: 'template', key: 'tagId', value: 'G-ABC1234' }] });
    container.addTag({ name: 'SDK de Tracking', type: 'html', parameter: [{ type: 'template', key: 'html', value: '<script>1</script>' }] });
    container.publishWorkspace();
    expect(await queryFilteredCatalog({ propertyAlias: ALIAS })).toMatchObject([{ eventName: 'ajeno', managed: false, qaItemId: null }]);
  });

  it('un evento retirado queda como revertido; si la versión se borró en GTM, no falla', async () => {
    const gone = await addEvent(container, 'viejo', { qa: true });
    await addEvent(container, 'compra', { qa: true });
    container.publishWorkspace();
    await syncPublished(ALIAS);
    removeTag(gone.tagId);
    container.publishWorkspace();
    expect((await queryFilteredCatalog({ propertyAlias: ALIAS })).map(({ eventName, status, containerVersionId }) => [eventName, status, containerVersionId])).toEqual([
      ['compra', 'active', '2'],
      ['viejo', 'removed', '1'],
    ]);
    expect(await names({ status: 'active' })).toEqual(['compra']);
    expect(await names({ status: 'removed' })).toEqual(['viejo']);
    container.versions = container.versions.filter((version) => version.containerVersionId !== '1');
    expect(await names()).toEqual(['compra']);
  });

  it('filtra por texto y por día completo', async () => {
    await addEvent(container, 'Compra_Web', { qa: true });
    container.publishWorkspace();
    await syncPublished(ALIAS);
    updatePropertyState(ALIAS, (state) => void (state.publications[0]!.detectedAt = '2026-09-10T23:30:00.000Z'));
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
    expect((await queryFilteredCatalog({})).map((row) => [row.propertyAlias, row.eventName]).sort()).toEqual([['otro', 'dos'], [ALIAS, 'uno']]);
  });
});

describe('huella de la configuración', () => {
  const content = { tag: [{ tagId: '1', ...ga4Event('compra'), firingTriggerId: ['2'] }], trigger: [{ triggerId: '2', ...customEvent('compra') }] };

  it('ignora nombre, huella de GTM y orden de las claves; nota cualquier cambio real', () => {
    const base = testedFingerprint(content, '1');
    const reordered = { firingTriggerId: ['2'], parameter: content.tag[0]!.parameter, type: 'gaawe', name: 'Otro', fingerprint: '9', path: 'x', tagId: '1' };
    expect(testedFingerprint({ ...content, tag: [reordered] }, '1')).toBe(base);
    expect(testedFingerprint({ ...content, trigger: [{ triggerId: '2', ...customEvent('otro') }] }, '1')).not.toBe(base);
    expect(testedFingerprint(content, '99')).toBeNull();
  });

  it.each([
    ['de la galería', 'cvt_ABC12', { templateId: '7', galleryReference: { galleryTemplateId: 'ABC12' } }],
    ['propia', 'cvt_500_7', { templateId: '7' }],
  ])('cambia si se edita la plantilla %s que usa el tag, y no con otra plantilla', (_kind, type, template) => {
    const of = (code: string, other = 'x') =>
      testedFingerprint({ tag: [{ tagId: '1', type }], customTemplate: [{ templateId: '8', templateData: other }, { ...template, templateData: code }] }, '1');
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

  it('encuentra variables con comillas o barras en el nombre, y no se cuelga si se citan en círculo', () => {
    expect(references({ value: '{{Con "comillas"}} {{a\\b}}' })).toEqual(['Con "comillas"', 'a\\b']);
    const loop = [{ name: 'A', type: 'v', parameter: [{ value: '{{B}}' }] }, { name: 'B', type: 'v', parameter: [{ value: '{{A}}' }] }];
    expect(testedFingerprint({ tag: [{ tagId: '1', parameter: [{ value: '{{A}}' }] }], variable: loop }, '1')).toMatch(/^[0-9a-f]{64}$/);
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
    expect([...readDescriptions('Cliente', ALIAS)]).toEqual([['compra\ncurrency', 'Moneda'], ['compra\nvalue', 'Total final']]);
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
    expect(await saveCatalog(ALIAS)).toEqual({ files: [clientPath('Cliente', 'catalog.md')], events: 2, notUpdated: [] });
    const text = inventory();
    expect(text).toMatch(/\| compra \|.*\| GA4.*Evento es «compra».*currency: Moneda del pedido.*\| Publicado \| \d+ \|/);
    expect(text).toContain('| registro |');
    // Los nombres vienen de GTM: no agregan secciones ni muestran correos.
    expect(text.match(/^## .+$/gm)).toEqual([`## ${ALIAS}`]);
    expect(text).not.toContain('ana@example.com');
  });

  it('al actualizar reescribe la tabla, conserva lo que escribió la persona y marca lo retirado', async () => {
    await saveCatalog();
    appendFileSync(clientPath('Cliente', 'catalog.md'), '\nNota de Ana.\n');
    container.workspace().tag.splice(1, 1);
    container.addTag(ga4Event('contacto'));
    container.publishWorkspace();
    expect((await saveCatalog()).events).toBe(2);
    const text = inventory();
    expect(text).toContain('Nota de Ana.');
    expect(text).toMatch(/\| contacto \|.*Publicado/);
    expect(text).toMatch(/\| registro \|.*Ya no está publicado/);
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
    expect(files.map((file) => dirname(file)).sort()).toEqual([join(notesRoot(), 'Cliente', 'reports'), join(notesRoot(), 'Otro', 'reports')]);
    expect(readFileSync(files.find((file) => file.includes('Otro'))!, 'utf8')).not.toContain('| compra |');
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
