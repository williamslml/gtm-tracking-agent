/** Auditoría completa y sus exportaciones: lo que no se revisó nunca figura como aprobado. */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { exportAudit, renderAudit } from '../src/audit/export.js';
import { auditProperty, type AuditReport } from '../src/audit/service.js';
import { monitorProperty } from '../src/ga4/monitor.js';
import { partOf } from '../src/audit/scope.js';
import { changeWatchlist } from '../src/ga4/watchlist.js';
import { linkGa4, setGa4ApiForTests } from '../src/ga4/report.js';
import { detectContainerRoles } from '../src/gtm/container-detection.js';
import { grantPlatformConsent } from '../src/gtm/platform-consents.js';
import { AppError } from '../src/lib/errors.js';
import { updatePropertyState } from '../src/store/state.js';
import { fakeGtm, registerTestProperty, type FakeContainer } from './helpers/fake-gtm.js';
import { addEvent, ALIAS, constant, ga4Event } from './helpers/release.js';

vi.mock('../src/stape/gateway.js', async () => (await import('./helpers/fake-gtm.js')).gatewayMock());
vi.mock('../src/gtm/container-detection.js', async (original) => ({
  ...(await original<object>()),
  detectContainerRoles: vi.fn(),
}));
vi.mock('../src/ga4/monitor.js', async (original) => ({ ...(await original<object>()), monitorProperty: vi.fn() }));

const detect = vi.mocked(detectContainerRoles);
const monitor = vi.mocked(monitorProperty);
let container: FakeContainer;
beforeEach(async () => {
  fakeGtm.reset();
  detect
    .mockReset()
    .mockResolvedValue({ pages: [{ path: '/' }], containers: [], platforms: [], warnings: [] } as never);
  monitor.mockReset();
  container = await registerTestProperty(ALIAS, { client: 'Cliente', baseUrl: 'https://sitio.test' });
});
const unreviewed = (report: AuditReport) => report.notReviewed.join('\n');
const linkAnalytics = async () => {
  setGa4ApiForTests({ getProperty: async () => ({ timeZone: 'UTC' }) } as never);
  await linkGa4(ALIAS, '30', null);
  setGa4ApiForTests(null);
};

describe('lo que no se pudo revisar', () => {
  it('sin publicar: lo dice, y no pierde lo que mostró el sitio', async () => {
    detect.mockResolvedValue({
      pages: [{ path: '/' }],
      containers: [],
      platforms: [],
      warnings: ['Este contenedor no carga en el sitio.'],
    } as never);
    const report = await auditProperty(ALIAS);
    expect(report.published).toBeNull();
    expect(unreviewed(report)).toMatch(/todavía no publicó ninguna/);
    expect(unreviewed(report)).toContain('Este contenedor no carga en el sitio.');
    expect(renderAudit(report)).toContain('No hay una versión publicada que revisar.');
    expect(renderAudit(report)).not.toContain('Las reglas no encontraron problemas');
  });

  it('cada parte que falla aparece con su motivo, y el resto se revisa igual', async () => {
    await linkAnalytics();
    container.addTag(ga4Event('compra'));
    container.publishWorkspace();
    detect.mockRejectedValue(new AppError('EXTERNAL_SERVICE_ERROR', 'El sitio no respondió.'));
    monitor.mockRejectedValue(new Error('ruta interna C:\\secreta'));
    const report = await auditProperty(ALIAS);
    expect(report.published!.findings.length).toBeGreaterThan(0);
    expect(report.notReviewed).toEqual(
      expect.arrayContaining([
        'Sitio: El sitio no respondió.',
        'Llegada de eventos a GA4: ocurrió un error inesperado.',
      ])
    );
    expect(unreviewed(report)).not.toContain('secreta');
  });

  it('declara lo que no se pidió, lo que falta vincular y lo que las reglas no alcanzan a ver', async () => {
    updatePropertyState(ALIAS, (state) => void (state.activeWorkspaceId = null));
    container.addTag({
      name: 'Dinámico',
      type: 'gaawe',
      parameter: [{ type: 'template', key: 'eventName', value: '{{Event}}' }],
    });
    container.addTag({
      name: 'Código',
      type: 'html',
      parameter: [{ type: 'template', key: 'html', value: '<script>x()</script>' }],
    });
    container.addVariable({
      name: 'Dato',
      type: 'jsm',
      parameter: [{ type: 'template', key: 'javascript', value: 'function() { return 1; }' }],
    });
    container.publishWorkspace();
    const report = await auditProperty(ALIAS, { checkSite: false });
    expect(detect).not.toHaveBeenCalled();
    // Sin workspace activo en el plugin, se revisa el que usa el contenedor.
    expect(report.workspace?.workspaceId).toBe(container.workspace().workspaceId);
    for (const text of [
      /Sitio: no se pidió/,
      /no tiene GA4 vinculado/,
      /su nombre sale de una variable/,
      /Datos personales en 1 tag/,
      /Datos personales en 1 variable\(s\) de JavaScript/,
    ])
      expect(unreviewed(report)).toMatch(text);
  });

  it('las páginas que no cargaron y las limitaciones de GA4 también cuentan', async () => {
    await linkAnalytics();
    container.addTag(ga4Event('compra'));
    container.publishWorkspace();
    detect.mockResolvedValue({
      pages: [{ path: '/' }, { path: '/a', error: 'x' }],
      containers: [],
      platforms: [],
      warnings: ['No se pudo revisar /a: x'],
    } as never);
    monitor.mockResolvedValue({
      dataUntil: '2026-09-13',
      warnings: ['GA4 entregó una muestra.'],
      notInGa4: [{}],
      events: [
        {
          eventName: 'compra',
          count: 0,
          previousCount: 0,
          lastSeen: null,
          ga4Health: 'no_data',
          tags: [{ tagId: '1' }],
        },
        { eventName: 'caido', count: 1, previousCount: 90, lastSeen: '2026-09-01', ga4Health: 'failed', tags: [] },
        {
          eventName: 'cortado',
          count: 600,
          previousCount: 700,
          lastSeen: '2026-09-12',
          since: '2026-09-13',
          ga4Health: 'failed',
          tags: [],
        },
        { eventName: 'callado', count: 0, previousCount: 0, lastSeen: '2026-08-20', ga4Health: 'degraded', tags: [] },
        { eventName: 'mudo', count: 0, previousCount: 0, lastSeen: '2026-08-20', ga4Health: 'failed', tags: [] },
        { eventName: 'bien', count: 5, previousCount: 5, lastSeen: '2026-09-13', ga4Health: 'ok', tags: [] },
      ],
    } as never);
    const report = await auditProperty(ALIAS);
    expect(report.notReviewed).toEqual(
      expect.arrayContaining([
        'Sitio: no cargaron 1 de 2 páginas.',
        'GA4: GA4 entregó una muestra.',
        'Llegada a otras plataformas: GA4 no puede confirmar 1 evento(s).',
      ])
    );
    expect(
      report
        .published!.findings.filter((item) => item.rule === 'evento-no-llega-a-ga4')
        .map((item) => [item.entity.name, item.confidence])
    ).toEqual([
      ['caido', 'comprobado'],
      ['cortado', 'comprobado'],
      ['compra', 'por revisar'],
      ['callado', 'por revisar'],
      ['mudo', 'por revisar'],
    ]);
    const evidence = report.published!.findings.map((item) => item.evidence).join();
    expect(evidence).not.toMatch(/Cayó: 0 frente a 0/);
    expect(evidence).toContain('Cayó: 1 frente a 90');
    // Seis días normales y el último en cero no es «600 frente a 700».
    expect(evidence).toContain('Dejó de llegar a GA4 desde el 2026-09-13.');
    expect(monitor.mock.calls[0]![2]).toEqual({});
    expect(report.published!.findings.some((item) => item.rule === 'sitio')).toBe(false);
  });

  it('una caída con filas que GA4 no entregó queda por revisar', async () => {
    await linkAnalytics();
    container.addTag(ga4Event('compra'));
    container.publishWorkspace();
    setGa4ApiForTests({
      listAccountSummaries: async () => [],
      getProperty: async () => ({ timeZone: 'America/Lima' }),
      runReport: async ({ dateRanges }: { dateRanges: Array<{ endDate: string }> }) => ({
        rows: [21, 20, 19, 18, 17, 16, 15, 14, 13, 12, 11, 10].flatMap((ago) => {
          const day = new Date(Date.parse(dateRanges[0]!.endDate) - ago * 86_400_000).toISOString().slice(0, 10);
          return ['compra', 'page_view'].map((name) => ({
            dimensionValues: [{ value: day.replaceAll('-', '') }, { value: name }],
            metricValues: [{ value: '90' }],
          }));
        }),
        metadata: { subjectToThresholding: true },
      }),
    } as never);
    const { monitorProperty: real } =
      await vi.importActual<typeof import('../src/ga4/monitor.js')>('../src/ga4/monitor.js');
    monitor.mockImplementation(real);
    const report = await auditProperty(ALIAS, { checkSite: false });
    const found = report.published!.findings.find((item) => item.rule === 'evento-no-llega-a-ga4');
    expect(found).toMatchObject({ confidence: 'por revisar', evidence: expect.stringContaining('Cayó') });
    expect(unreviewed(report)).toMatch(/ocultó datos de pocos usuarios/);
  });

  it('si GTM no responde, no hay informe', async () => {
    fakeGtm.fail('gtm_version_read.live', '500', 5);
    await expect(auditProperty(ALIAS)).rejects.toMatchObject({ code: 'GTM_API_ERROR' });
  });

  it('cancelar la detiene', async () => {
    const controller = new AbortController();
    detect.mockImplementation(async () => {
      controller.abort(new Error('cancelada'));
      throw new Error('navegador cerrado');
    });
    await expect(auditProperty(ALIAS, {}, { signal: controller.signal })).rejects.toThrow('cancelada');
  });
});

it('un evento elegido que registra el SDK en segundo lugar trae su tag', () => {
  const tag = {
    tagId: '1',
    name: 'SDK formulario',
    type: 'html',
    parameter: [
      {
        type: 'template',
        key: 'html',
        value:
          "<script>window.tracker.registerEvent({ name: 'abrir' }); window.tracker.registerEvent({ name: 'enviar', otherwise: { name: 'abandonar' } });</script>",
      },
    ],
  };
  for (const name of ['abrir', 'enviar', 'abandonar'])
    expect(partOf({ tag: [tag] }, new Set([name])).tag).toHaveLength(1);
  expect(partOf({ tag: [tag] }, new Set(['otro'])).tag).toHaveLength(0);
});

describe('alcance', () => {
  it('un problema que solo cambia de texto no cuenta como resuelto', async () => {
    await addEvent(container, 'compra', { qa: true });
    container.addTag({
      ...ga4Event('compra'),
      name: 'Copia',
      firingTriggerId: container.workspace().tag[0]!.firingTriggerId,
    });
    container.publishWorkspace();
    updatePropertyState(ALIAS, (state) => void (state.activeWorkspaceId = container.workspace().workspaceId));
    container.addTag({
      ...ga4Event('compra'),
      name: 'Otra',
      firingTriggerId: container.workspace().tag[0]!.firingTriggerId,
    });
    const { published, workspace } = await auditProperty(ALIAS);
    expect(published!.findings.map((item) => item.rule)).toContain('evento-duplicado');
    expect(workspace!.newFindings.map((item) => item.rule)).toContain('evento-duplicado');
    expect(workspace!.resolved).toBe(0);
  });

  it('separa lo publicado de lo que agregaría el workspace, y no escribe en GTM', async () => {
    await addEvent(container, 'compra', { qa: true });
    container.addVariable(constant('Sobrante', '1'));
    container.publishWorkspace();
    updatePropertyState(ALIAS, (state) => void (state.activeWorkspaceId = container.workspace().workspaceId));
    container.workspace().variable.splice(0, 1);
    container.addTag({ name: 'Nueva sin trigger', type: 'img' });
    const report = await auditProperty(ALIAS);
    expect(report.published!.findings.map((item) => item.entity.name)).toContain('Sobrante');
    expect(report.workspace!.newFindings.map((item) => item.entity.name)).toEqual(['Nueva sin trigger']);
    expect(report.workspace!.resolved).toBe(1);
    expect(fakeGtm.writes()).toEqual([]);
  });

  it('avisa del mismo destino en dos contenedores del cliente', async () => {
    await registerTestProperty('landing', { client: 'Cliente' });
    for (const propertyAlias of [ALIAS, 'landing'])
      await grantPlatformConsent({ propertyAlias, platform: 'ga4', platformId: 'G-ABC1234', consentedBy: 'Ana' });
    container.addTag(ga4Event('compra'));
    container.publishWorkspace();
    const { published } = await auditProperty(ALIAS);
    expect(published!.findings.filter((item) => item.rule === 'destino-en-varios-contenedores')).toMatchObject([
      { confidence: 'por revisar', evidence: expect.stringContaining('landing') },
    ]);
  });
});

it('el destino repetido de otras dos propiedades no se atribuye a una de nombre parecido', async () => {
  for (const [alias, platformId] of [
    [ALIAS, 'G-OTRO1234'],
    [`${ALIAS}2`, 'G-ABC1234'],
    [`mi ${ALIAS}`, 'G-ABC1234'],
    [`tienda y desde ${ALIAS} en linea`, 'G-ABC1234'],
  ] as const) {
    if (alias !== ALIAS) await registerTestProperty(alias, { client: 'Cliente' });
    await grantPlatformConsent({ propertyAlias: alias, platform: 'ga4', platformId, consentedBy: 'Ana' });
  }
  container.addTag(ga4Event('compra'));
  container.publishWorkspace();
  const { published } = await auditProperty(ALIAS);
  expect(published!.findings.filter((item) => item.rule === 'destino-en-varios-contenedores')).toEqual([]);
});

describe('solo los eventos elegidos', () => {
  const choose = (...names: string[]) =>
    changeWatchlist(
      { alias: ALIAS, client: 'Cliente' },
      names.map((eventName) => ({ eventName })),
      []
    );
  const audit = () => auditProperty(ALIAS, { scope: 'monitored', checkSite: false });
  const found = (report: AuditReport) => report.published!.findings.map((item) => [item.rule, item.entity.name]);

  it('sin eventos elegidos no audita', async () => {
    await expect(audit()).rejects.toThrow('monitoring.md');
  });

  it('muestra los problemas de sus tags y variables, y deja fuera los del resto', async () => {
    await addEvent(container, 'compra', { parameters: { value: '{{Total}}' } });
    container.addVariable({
      name: 'Total',
      type: 'jsm',
      parameter: [{ type: 'template', key: 'javascript', value: 'function(){return {{No existe}}}' }],
    });
    container.addVariable(constant('Sobrante', '1'));
    container.addTag({ ...ga4Event('scroll'), firingTriggerId: ['999'] });
    container.publishWorkspace();
    choose('compra');
    const report = await audit();
    expect(found(report)).toContainEqual(['referencia-rota', 'Total']);
    expect(found(report).flat()).not.toEqual(expect.arrayContaining(['Sobrante']));
    expect(found(report).flat()).not.toEqual(expect.arrayContaining(['GA4 scroll']));
    expect(report.published!.reviewed).toEqual({ tags: 1, triggers: 1, variables: 1, events: 1 });
    expect(unreviewed(report)).toContain('El resto del contenedor');
    expect(found(await auditProperty(ALIAS, { checkSite: false })).flat()).toEqual(
      expect.arrayContaining(['Sobrante', 'GA4 scroll'])
    );
  });

  it('ve un problema compartido aunque el hallazgo nombre primero a otro tag', async () => {
    container.addTag({ ...ga4Event('Compra'), firingTriggerId: ['2147479553'] });
    container.addTag({ ...ga4Event('compra'), firingTriggerId: ['2147479553'] });
    container.publishWorkspace();
    choose('compra');
    expect(found(await audit())).toContainEqual(['nombre-incoherente', 'Compra']);
  });

  it('sigue la cadena entera: tags en secuencia, triggers de un grupo y variables que usan otras', () => {
    const uses = (name: string) => [{ type: 'template', key: 'value', value: `{{${name}}}` }];
    const part = partOf(
      {
        tag: [
          {
            ...ga4Event('compra'),
            tagId: '1',
            firingTriggerId: ['10'],
            blockingTriggerId: ['13'],
            setupTag: [{ tagName: 'Antes' }],
            teardownTag: [{ tagName: 'Después' }],
          },
          { tagId: '2', name: 'Antes', type: 'html', parameter: uses('Una') },
          { tagId: '3', name: 'Después', type: 'html' },
          { tagId: '4', name: 'Ajeno', type: 'html', firingTriggerId: ['12'], parameter: uses('Ajena') },
        ],
        trigger: [
          {
            triggerId: '10',
            type: 'triggerGroup',
            parameter: [{ type: 'list', key: 'triggerIds', list: [{ type: 'triggerReference', value: '11' }] }],
          },
          { triggerId: '11', type: 'click' },
          { triggerId: '12', type: 'click' },
          { triggerId: '13', type: 'click' },
        ],
        variable: [
          { variableId: '20', name: 'Una', type: 'jsm', parameter: uses('Otra') },
          { variableId: '21', name: 'Otra', type: 'c' },
          { variableId: '22', name: 'Ajena', type: 'c' },
        ],
      },
      new Set(['compra'])
    );
    expect(part.tag!.map((item) => item.tagId).sort()).toEqual(['1', '2', '3']);
    expect(part.trigger!.map((item) => item.triggerId).sort()).toEqual(['10', '11', '13']);
    expect(part.variable!.map((item) => item.variableId).sort()).toEqual(['20', '21']);
  });

  it('incluye el tag base de su destino', async () => {
    const base = (name: string, id: string) => ({
      name,
      type: 'googtag',
      firingTriggerId: ['2147479553'],
      parameter: [{ type: 'template', key: 'tagId', value: id }],
    });
    for (const [name, id] of [
      ['Base', 'G-ABC1234'],
      ['Base copia', 'G-ABC1234'],
      ['Otra', 'G-OTRA999'],
      ['Otra copia', 'G-OTRA999'],
    ] as const)
      container.addTag(base(name, id));
    container.addTag({ ...ga4Event('compra'), firingTriggerId: ['2147479553'] });
    container.publishWorkspace();
    choose('compra');
    expect(found(await audit()).filter(([rule]) => rule === 'destino-duplicado')).toEqual([
      ['destino-duplicado', 'Base'],
    ]);
  });

  it('avisa si uno dejó de estar publicado y si el workspace lo apaga', async () => {
    const { tagId } = await addEvent(container, 'compra');
    container.publishWorkspace();
    updatePropertyState(ALIAS, (state) => void (state.activeWorkspaceId = container.workspace().workspaceId));
    container.workspace().tag.find((tag) => tag.tagId === tagId)!.paused = true;
    container.addTag({ name: 'Nueva sin trigger', type: 'img' });
    choose('compra', 'retirado');
    const report = await audit();
    expect(found(report)).toContainEqual(['evento-vigilado-sin-publicar', 'retirado']);
    expect(report.workspace!.newFindings.map((item) => item.rule)).toEqual(['tag-en-pausa']);
    expect(renderAudit(report)).toContain('solo los eventos elegidos');
  });

  it('un evento vigilado en pausa se avisa como pausado', async () => {
    container.addTag({ ...ga4Event('compra'), paused: true });
    container.publishWorkspace();
    choose('compra');
    const report = await audit();
    expect(report.published!.findings).toContainEqual(
      expect.objectContaining({
        rule: 'evento-vigilado-sin-publicar',
        evidence: expect.stringMatching(/en pausa en lo publicado/),
      })
    );
  });

  it('compara con GA4 solo esos', async () => {
    await linkAnalytics();
    container.addTag(ga4Event('compra'));
    container.publishWorkspace();
    choose('compra');
    monitor.mockResolvedValue({
      dataUntil: '2026-09-13',
      warnings: [],
      notInGa4: [],
      notPublished: [],
      events: [],
    } as never);
    await audit();
    expect(monitor.mock.calls[0]![2]).toEqual({ only: ['compra'] });
  });
});

describe('exportaciones', () => {
  const secrets = ['ana@example.com', 'ya29.secreto-de-google', 'clave-muy-secreta', 'eyJhbGciOi.eyJzdWIi.firma'];
  const report = (): AuditReport => ({
    propertyAlias: ALIAS,
    scope: 'all',
    containerPublicId: 'GTM-AAA',
    auditedAt: '2026-09-15T00:00:00.000Z',
    published: {
      containerVersionId: '7',
      name: 'x',
      reviewed: { tags: 1, triggers: 1, variables: 1, events: 1 },
      findings: [
        {
          rule: 'html-riesgoso',
          severity: 'alta',
          confidence: 'comprobado',
          entity: { kind: 'tag', id: '1', name: '=HYPERLINK("x") | ana@example.com' },
          evidence: `Bearer ${secrets[1]} api_key=clave-muy-secreta ${secrets[3]}`,
          impact: 'uno\n## Sin revisar',
          fix: 'x',
        },
      ],
    },
    workspace: { workspaceId: '3', newFindings: [], resolved: 0 },
    notReviewed: ['Sitio: respondió ana@example.com token=clave-muy-secreta'],
  });

  it('md sin secretos ni correos, y un texto ajeno no agrega secciones', async () => {
    const file = await exportAudit(report());
    expect(file).toMatch(/\.md$/);
    const text = readFileSync(file, 'utf8');
    for (const secret of secrets) expect(text).not.toContain(secret);
    expect(text.match(/^## .+$/gm)).toEqual(['## Publicado', '## Cambios sin publicar', '## Sin revisar']);
    expect(text).toContain('- Sitio: respondió [correo]');
    expect(text).toContain('no certifica');
  });

  it('un nombre de GTM o un aviso no dejan HTML, enlaces, imágenes ni secciones', async () => {
    const hostile = '<img src=x onerror=alert(1)> [v](javascript:x) ![p](https://malo.test/a.png)\n\n## Falsa';
    const base = report();
    const [finding] = base.published!.findings;
    const text = readFileSync(
      await exportAudit({
        ...base,
        published: {
          ...base.published!,
          findings: [{ ...finding!, entity: { ...finding!.entity, name: hostile }, evidence: hostile }],
        },
        workspace: { workspaceId: '3', newFindings: [{ ...finding!, fix: hostile }], resolved: 0 },
        notReviewed: [hostile],
      }),
      'utf8'
    );
    expect(text).not.toMatch(/<(?!br>)|\]\(/);
    expect(text.match(/^## .+$/gm)).toEqual(['## Publicado', '## Cambios sin publicar', '## Sin revisar']);
  });
});
