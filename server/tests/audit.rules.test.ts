/** Un contenedor con cada problema y uno sano: las reglas encuentran lo primero y callan en lo segundo. */
import type { tagmanager_v2 } from 'googleapis';
import { afterEach, describe, expect, it } from 'vitest';
import { runRules, sortFindings, type Finding } from '../src/audit/rules.js';
import { setSdkReleaseForTests } from '../src/config/sdk-release.js';
import { buildTrackingSdkTagHtml } from '../src/gtm/tracking-sdk-install.js';
import type { Knowledge } from '../src/gtm/knowledge.js';
import { constant, customEvent, ga4Event } from './helpers/release.js';

type Version = tagmanager_v2.Schema$ContainerVersion;
type Tag = tagmanager_v2.Schema$Tag;

const ALL_PAGES = '2147479553';
const CONSENT_INIT = '2147479572';
const sdkUrl = (version: string) =>
  `https://cdn.jsdelivr.net/gh/prueba/sdk@aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/sdk/releases/${version}/tracking-sdk.js`;
const template = (key: string, value: string) => ({ type: 'template', key, value });
const html = (value: string) => [template('html', value)];
const sdkTag = (url: string | null, overrides: Tag = {}): Tag => ({
  tagId: '90',
  name: 'SDK de Tracking',
  type: 'html',
  parameter: html(`<script>window.__trackingSdkDispatcher = 1;${url ? `var u = "${url}";` : ''}</script>`),
  firingTriggerId: [ALL_PAGES],
  ...overrides,
});
/** El tag que escribe el plugin, con su comprobación del archivo. */
const installedSdk = (overrides: Tag = {}): Tag =>
  sdkTag(null, {
    parameter: html(buildTrackingSdkTagHtml({ url: sdkUrl('2.0.0'), integrity: 'sha384-x' })),
    ...overrides,
  });
const sdkEvent = (name: string) => html(`<script>window.tracker.registerEvent({ name: '${name}' });</script>`);
const pixel = (id: string) => html(`<script>fbq('init', '${id}'); fbq('track', 'PageView');</script>`);
const known = (...names: string[]) =>
  ({
    events: names.map((name) => ({ name, description: '', protectionLevel: 'custom', parameters: [] })),
    parameters: [],
    warnings: [],
  }) as Knowledge;
const audit = (version: Version, knowledge: Knowledge | null = null, now?: Date) =>
  runRules({ version, knowledge, now });
const of = (findings: Finding[], rule: string) => findings.filter((item) => item.rule === rule);
const click = (triggerId: string) => ({ triggerId, name: `Clic ${triggerId}`, type: 'click' });

setSdkReleaseForTests({
  repository: 'prueba/sdk',
  commit: 'a'.repeat(40),
  version: '2.0.0',
  file: 'tracking-sdk.js',
  integrity: 'sha384-x',
});
afterEach(() =>
  setSdkReleaseForTests({
    repository: 'prueba/sdk',
    commit: 'a'.repeat(40),
    version: '2.0.0',
    file: 'tracking-sdk.js',
    integrity: 'sha384-x',
  })
);

/** Un contenedor real y bien hecho, con todo lo que suele confundir a una regla. */
const healthy = (): Version => ({
  containerVersionId: '1',
  containerId: '20',
  tag: [
    {
      tagId: '1',
      name: 'Consentimiento',
      type: 'html',
      firingTriggerId: [CONSENT_INIT],
      parameter: html("<script>gtag('consent', 'default', { ad_storage: 'denied' });</script>"),
    },
    {
      tagId: '2',
      name: 'Base',
      type: 'googtag',
      firingTriggerId: [ALL_PAGES],
      parameter: [template('tagId', '{{ID de GA4}}')],
    },
    { tagId: '3', ...ga4Event('compra', { value: '{{Total}}', page: '{{Page Path}}' }), firingTriggerId: ['10'] },
    // El mismo evento a otro destino no es un duplicado.
    {
      tagId: '4',
      name: 'GA4 compra regional',
      type: 'gaawe',
      firingTriggerId: ['10'],
      parameter: [template('eventName', 'compra'), template('measurementIdOverride', 'G-XYZ9876')],
    },
    {
      tagId: '5',
      name: 'Píxel',
      type: 'html',
      firingTriggerId: [ALL_PAGES],
      setupTag: [{ tagName: 'Preparación' }],
      consentSettings: { consentStatus: 'needed' },
      parameter: pixel('123456789'),
    },
    {
      tagId: '6',
      name: 'Preparación',
      type: 'html',
      parameter: html('<script>window.listo = {{Con "comillas"}};</script>'),
    },
    { tagId: '7', name: 'Registro', type: 'html', firingTriggerId: ['12'], parameter: sdkEvent('registro') },
    installedSdk(),
  ],
  trigger: [
    { triggerId: '10', ...customEvent('compra') },
    { triggerId: '11', name: 'Miembro', type: 'windowLoaded' },
    {
      triggerId: '12',
      name: 'Grupo',
      type: 'triggerGroup',
      parameter: [{ type: 'list', key: 'triggerIds', list: [{ type: 'triggerReference', value: '11' }] }],
    },
    { triggerId: '13', name: 'Zona', type: 'pageview' },
  ],
  variable: [
    constant('ID de GA4', 'G-ABC1234'),
    { name: 'Total', type: 'v', parameter: [template('name', '{{Clave}}')] },
    constant('Clave', 'total'),
    { name: 'Con "comillas"', type: 'v' },
  ].map((item, i) => ({ ...item, variableId: String(i + 1) })),
  builtInVariable: [{ name: 'Page Path', type: 'pagePath' }],
  zone: [{ zoneId: '1', boundary: { customEvaluationTriggerId: ['13'] } }],
});

describe('contenedor sano', () => {
  it('no produce ningún hallazgo', () => {
    expect(audit(healthy(), known('compra', 'registro'))).toEqual([]);
  });

  it('uno vacío tampoco', () => {
    expect(audit({})).toEqual([]);
  });
});

describe('contenedor con problemas', () => {
  const broken = (): Version => ({
    containerVersionId: '1',
    tag: [
      {
        tagId: '1',
        name: 'Base A',
        type: 'googtag',
        firingTriggerId: [ALL_PAGES],
        parameter: [template('tagId', 'G-ABC1234')],
      },
      {
        tagId: '2',
        name: 'Base B',
        type: 'googtag',
        firingTriggerId: [ALL_PAGES],
        parameter: [template('tagId', '{{ID}}')],
      },
      { tagId: '3', ...ga4Event('compra'), firingTriggerId: ['10'] },
      { tagId: '4', ...ga4Event('compra'), name: 'GA4 compra otra vez', firingTriggerId: ['10'] },
      { tagId: '5', ...ga4Event('Compra', { email: '{{Correo}}' }), firingTriggerId: ['99'] },
      { tagId: '6', ...ga4Event('sign_upp', { x: '{{No existe}}' }), firingTriggerId: ['10'] },
      { tagId: '7', name: 'Pausada', type: 'gaawe', paused: true, firingTriggerId: ['10'] },
      { tagId: '8', name: 'Suelta', type: 'img' },
      { tagId: '9', name: 'Vencida', type: 'img', firingTriggerId: ['10'], scheduleEndMs: '1000' },
      {
        tagId: '10',
        name: 'Riesgosa',
        type: 'html',
        firingTriggerId: ['10'],
        parameter: html('<script>eval({{ID}})</script><script src="http://x.test/a.js"></script>'),
      },
      { tagId: '11', name: 'Rota', type: 'html', firingTriggerId: ['10'], parameter: html('<script>var = ;</script>') },
      { tagId: '12', name: 'Píxel', type: 'html', firingTriggerId: ['10'], parameter: pixel('123456789') },
      sdkTag(sdkUrl('1.0.0')),
      sdkTag(sdkUrl('2.0.0'), { tagId: '91', name: 'SDK de Tracking 2' }),
    ],
    trigger: [{ triggerId: '10', ...customEvent('compra') }, click('11')],
    variable: [
      { ...constant('ID', 'G-ABC1234'), variableId: '1' },
      { ...constant('Sobrante', '1'), variableId: '2' },
      { name: 'Correo', type: 'v', variableId: '3' },
    ],
  });

  it('encuentra cada problema', () => {
    const findings = audit(broken(), known('compra', 'sign_up'));
    const rules = [...new Set(findings.map((item) => item.rule))].sort();
    expect(rules).toEqual(
      [
        'trigger-sin-uso',
        'consentimiento-sin-configurar',
        'consentimiento-sin-valor-inicial',
        'datos-personales',
        'destino-duplicado',
        'tag-en-pausa',
        'tag-sin-trigger',
        'tag-vencido',
        'evento-duplicado',
        'html-riesgoso',
        'nombre-incoherente',
        'referencia-rota',
        'sdk',
        'variable-sin-uso',
      ].sort()
    );
    // La constante se resuelve: las dos bases cargan el mismo ID.
    expect(of(findings, 'destino-duplicado')).toMatchObject([
      { severity: 'alta', confidence: 'comprobado', evidence: expect.stringMatching(/G-ABC1234.*2 veces/) },
    ]);
    expect(of(findings, 'evento-duplicado')).toMatchObject([
      { severity: 'alta', evidence: expect.stringContaining('«compra»') },
    ]);
    expect(
      of(findings, 'referencia-rota')
        .map((item) => item.evidence)
        .sort()
    ).toEqual(['Usa triggers que no existen: 99.', 'Usa variables que no existen: «No existe».']);
    expect(of(findings, 'html-riesgoso').map((item) => [item.entity.name, item.confidence])).toEqual(
      expect.arrayContaining([
        ['Riesgosa', 'comprobado'],
        ['Rota', 'por revisar'],
      ])
    );
    expect(of(findings, 'variable-sin-uso').map((item) => item.entity.name)).toEqual(['Sobrante']);
    expect(of(findings, 'trigger-sin-uso').map((item) => item.entity.id)).toEqual(['11']);
    expect(
      of(findings, 'nombre-incoherente')
        .map((item) => item.evidence)
        .join()
    ).toMatch(/varias formas: «compra», «Compra».*«sign_up»/s);
    expect(of(findings, 'sdk')).toMatchObject([{ severity: 'alta', evidence: expect.stringContaining('2 tags') }]);
    expect(findings.every((item) => item.evidence && item.impact && item.fix && item.entity.name)).toBe(true);
  });

  it('ordena por gravedad y, dentro de ella, primero lo comprobado', () => {
    const findings = audit(broken());
    expect(sortFindings([...findings].reverse()).map((item) => `${item.severity} ${item.confidence}`)).toEqual(
      findings.map((item) => `${item.severity} ${item.confidence}`)
    );
    expect(findings[0]).toMatchObject({ severity: 'alta', confidence: 'comprobado' });
    expect(findings.at(-1)!.severity).toBe('baja');
  });

  it('ordenar no cambia el original', () => {
    const findings = Object.freeze(audit(broken())) as Finding[];
    expect(() => sortFindings(findings)).not.toThrow();
  });
});

describe('duplicados', () => {
  const two = (a: Tag, b: Tag, extra: Version = {}) =>
    audit({
      ...extra,
      tag: [
        { tagId: '1', name: 'A', ...a },
        { tagId: '2', name: 'B', ...b },
      ],
      trigger: [click('10'), click('11')],
    });

  it('con triggers distintos solo pide revisar', () => {
    const base = (id: string): Tag => ({ type: 'html', firingTriggerId: [id], parameter: pixel('123456789') });
    expect(of(two(base('10'), base('11')), 'destino-duplicado')).toMatchObject([
      { severity: 'media', confidence: 'por revisar' },
    ]);
    expect(of(two(base('10'), base('10')), 'destino-duplicado')).toMatchObject([
      { severity: 'alta', confidence: 'comprobado' },
    ]);
  });

  it('uno en todas las páginas y otro en una sola: pide revisar', () => {
    const tag = (name: string, trigger: string): Tag => ({
      tagId: trigger,
      name,
      type: 'googtag',
      firingTriggerId: [trigger],
      parameter: [template('tagId', 'G-ABC1234')],
    });
    const page = (filter?: tagmanager_v2.Schema$Condition[]): Version => ({
      tag: [tag('A', '2147479553'), tag('B', '10')],
      trigger: [{ triggerId: '10', name: 'Página', type: 'pageview', filter }],
    });
    expect(of(audit(page()), 'destino-duplicado')).toMatchObject([{ confidence: 'comprobado' }]);
    expect(of(audit(page([{ type: 'contains' }])), 'destino-duplicado')).toMatchObject([{ confidence: 'por revisar' }]);
  });

  it('una excepción distinta impide afirmar que coinciden', () => {
    const base = (blocking?: string[]): Tag => ({
      type: 'googtag',
      firingTriggerId: ['10'],
      blockingTriggerId: blocking,
      parameter: [template('tagId', 'G-ABC1234')],
    });
    expect(of(two(base(['11']), base()), 'destino-duplicado')).toMatchObject([{ confidence: 'por revisar' }]);
  });

  it('nota dos bases que usan la misma variable, aunque no se sepa su valor', () => {
    const base: Tag = { type: 'googtag', firingTriggerId: ['10'], parameter: [template('tagId', '{{Dinámica}}')] };
    expect(of(two(base, base, { variable: [{ name: 'Dinámica', type: 'v' }] }), 'destino-duplicado')).toHaveLength(1);
  });

  it('destinos distintos o el mismo evento con otro trigger no son duplicados', () => {
    const base = (id: string): Tag => ({
      type: 'googtag',
      firingTriggerId: ['10'],
      parameter: [template('tagId', id)],
    });
    expect(of(two(base('G-ABC1234'), base('G-XYZ9876')), 'destino-duplicado')).toEqual([]);
    expect(
      of(
        two({ ...ga4Event('x'), firingTriggerId: ['10'] }, { ...ga4Event('x'), firingTriggerId: ['11'] }),
        'evento-duplicado'
      )
    ).toEqual([]);
  });

  it('un HTML que solo menciona el ID no carga el destino; uno que lo configura, sí', () => {
    const base: Tag = { type: 'googtag', firingTriggerId: ['10'], parameter: [template('tagId', 'G-ABC1234')] };
    const code = (script: string): Tag => ({
      type: 'html',
      firingTriggerId: ['10'],
      parameter: html(`<script>${script}</script>`),
    });
    expect(of(two(base, code("gtag('event', 'x', { send_to: 'G-ABC1234' })")), 'destino-duplicado')).toEqual([]);
    expect(of(two(base, code("gtag('config', 'G-ABC1234')")), 'destino-duplicado')).toHaveLength(1);
    expect(
      of(
        two(base, {
          ...code(''),
          parameter: html('<script src="https://www.googletagmanager.com/gtag/js?id=G-ABC1234"></script>'),
        }),
        'destino-duplicado'
      )
    ).toHaveLength(1);
  });

  const event = (config: object, triggerId = '10'): Tag => ({
    type: 'html',
    firingTriggerId: [triggerId],
    parameter: html(`<script>window.tracker.registerEvent(${JSON.stringify(config)});</script>`),
  });
  const cta = {
    id: 'a',
    name: 'cta_click',
    trigger: 'click',
    selector: '#cta',
    filters: { pageFilter: { matchType: 'exact', paths: ['/'] } },
    parameters: [{ key: 'section', source: 'fixed', value: 'hero' }],
  };

  it('dos tags del SDK que registran lo mismo, con otro id, son un evento duplicado', () => {
    const again = { ...cta, id: 'b', parameters: [{ value: 'hero', source: 'fixed', key: 'section' }] };
    expect(of(two(event(cta), event(again)), 'evento-duplicado')).toMatchObject([
      {
        severity: 'alta',
        confidence: 'comprobado',
        tagIds: ['1', '2'],
        evidence: expect.stringContaining('«cta_click»'),
      },
    ]);
    expect(of(two(event(cta), event(again, '11')), 'evento-duplicado')).toMatchObject([
      { severity: 'media', confidence: 'por revisar' },
    ]);
  });

  it.each([
    ['el nombre', { name: 'otro' }],
    ['el selector', { selector: '#otro' }],
    ['la ruta', { filters: { pageFilter: { matchType: 'exact', paths: ['/otra'] } } }],
    ['un valor fijo', { parameters: [{ key: 'section', source: 'fixed', value: 'footer' }] }],
  ])('no es duplicado si cambia %s', (_what, change) => {
    expect(of(two(event(cta), event({ ...cta, id: 'b', ...change })), 'evento-duplicado')).toEqual([]);
  });

  it('no afirma nada de una configuración que no se puede leer entera', () => {
    const code: Tag = {
      type: 'html',
      firingTriggerId: ['10'],
      parameter: html(
        "<script>window.tracker.registerEvent({ name: 'cta_click', trigger: 'click', selector: cual });</script>"
      ),
    };
    expect(of(two(code, code), 'evento-duplicado')).toEqual([]);
  });

  it('un tag en pausa no cuenta', () => {
    const base: Tag = { type: 'googtag', firingTriggerId: ['10'], parameter: [template('tagId', 'G-ABC1234')] };
    expect(of(two(base, { ...base, paused: true }), 'destino-duplicado')).toEqual([]);
  });
});

describe('referencias', () => {
  it('una integrada que GTM no informa queda por revisar, no como error', () => {
    const findings = audit({
      tag: [{ tagId: '1', ...ga4Event('x', { a: '{{Click URL}}' }), firingTriggerId: [ALL_PAGES] }],
    });
    expect(of(findings, 'referencia-rota')).toMatchObject([{ severity: 'baja', confidence: 'por revisar' }]);
  });

  it('busca también en triggers, variables y tags de secuencia', () => {
    const findings = audit({
      tag: [{ tagId: '1', name: 'A', type: 'img', firingTriggerId: ['10'], setupTag: [{ tagName: 'Borrada' }] }],
      trigger: [{ ...click('10'), filter: [{ type: 'equals', parameter: [template('arg0', '{{Perdida 1}}')] }] }],
      variable: [{ name: 'V', type: 'v', parameter: [template('name', '{{Perdida 2}}')] }],
    });
    expect(
      of(findings, 'referencia-rota')
        .map((item) => item.entity.kind)
        .sort()
    ).toEqual(['tag', 'trigger', 'variable']);
  });
});

describe('datos personales', () => {
  const event = (parameters: Record<string, string>) =>
    audit({
      tag: [{ tagId: '1', ...ga4Event('x', parameters), firingTriggerId: [ALL_PAGES] }],
      variable: Object.values(parameters).map((value) => ({ name: value.slice(2, -2), type: 'v' })),
    });

  it.each([{ email: '{{A}}' }, { x: '{{DLV - user_email}}' }, { phone: '{{B}}' }, { x: '{{dlv.telefono}}' }])(
    'pide revisar %j',
    (parameters) => {
      expect(of(event(parameters as unknown as Record<string, string>), 'datos-personales')).toMatchObject([
        { severity: 'alta', confidence: 'por revisar' },
      ]);
    }
  );

  it.each([{ item_name: '{{Producto}}' }, { method: '{{Método}}' }, { email_type: '{{Tipo}}' }])(
    'no acusa a %j',
    (parameters) => {
      expect(of(event(parameters as unknown as Record<string, string>), 'datos-personales')).toEqual([]);
    }
  );

  it.each([{ x: 'ana@example.com' }, { phone: '999888777' }])(
    'un dato escrito como valor fijo queda comprobado: %j',
    (parameters) => {
      expect(of(event(parameters as unknown as Record<string, string>), 'datos-personales')).toMatchObject([
        { severity: 'alta', confidence: 'comprobado', evidence: expect.stringContaining('valor fijo') },
      ]);
    }
  );

  it('lo marca en un evento del SDK', () => {
    const tag: Tag = {
      tagId: '1',
      name: 'Alta',
      type: 'html',
      firingTriggerId: [ALL_PAGES],
      parameter: html(
        "<script>window.tracker.registerEvent({ name: 'alta', parameters: [{ key: 'email', source: 'fixed', value: 'ana@example.com' }] });</script>"
      ),
    };
    expect(of(audit({ tag: [tag] }), 'datos-personales')).toMatchObject([
      { confidence: 'comprobado', evidence: expect.stringContaining('«email»') },
    ]);
  });

  it('no repite el correo encontrado en la evidencia', () => {
    expect(JSON.stringify(event({ x: 'ana@example.com' }))).not.toContain('ana@example.com');
  });

  it('un nombre parecido al del SDK no libra a un tag de la revisión', () => {
    const findings = audit({
      tag: [
        {
          tagId: '1',
          name: 'SDK de Tracking',
          type: 'html',
          firingTriggerId: [ALL_PAGES],
          parameter: html('<script>eval({{email}})</script>'),
        },
      ],
      variable: [{ name: 'email', type: 'v' }],
    });
    expect(of(findings, 'html-riesgoso')).toHaveLength(1);
    expect(of(findings, 'datos-personales')).toHaveLength(1);
    expect(of(findings, 'sdk')).toMatchObject([{ severity: 'media', confidence: 'por revisar' }]);
  });
});

describe('SDK', () => {
  it.each(['2147479573', '2147479572', '10'])(
    'marca un tag que registra eventos al iniciar (trigger %s)',
    (triggerId) => {
      const findings = audit({
        tag: [
          { tagId: '1', name: 'Registro', type: 'html', firingTriggerId: [triggerId], parameter: sdkEvent('registro') },
          installedSdk(),
        ],
        trigger: [{ triggerId: '10', name: 'Inicio', type: 'init' }],
      });
      expect(of(findings, 'sdk')).toMatchObject([{ severity: 'alta', confidence: 'comprobado', entity: { id: '1' } }]);
    }
  );

  const event: Tag = {
    tagId: '1',
    name: 'Registro',
    type: 'html',
    firingTriggerId: ['10'],
    parameter: sdkEvent('registro'),
  };
  const sdk = (...tag: Tag[]) => of(audit({ tag, trigger: [click('10')] }), 'sdk');

  it.each([
    ['falta', [event], 'alta', /no lo carga/],
    ['está en pausa', [event, sdkTag(sdkUrl('2.0.0'), { paused: true })], 'alta', /no lo carga/],
    ['es otra versión', [event, sdkTag(sdkUrl('1.4.0'))], 'baja', /versión 1\.4\.0/],
    [
      'sale de otro servidor',
      [event, sdkTag('https://sitio.example/sdk/v1/tracking-sdk.js')],
      'baja',
      /otra dirección/,
    ],
    ['no comprueba el archivo', [event, sdkTag(sdkUrl('2.0.0'))], 'media', /sin comprobar/],
    ['no dice de dónde carga', [event, sdkTag(null)], 'media', /no se reconoce/],
  ] as Array<[string, Tag[], string, RegExp]>)('avisa si %s', (_case, tags, severity, evidence) => {
    expect(sdk(...tags)).toMatchObject([{ severity, evidence: expect.stringMatching(evidence) }]);
  });

  it('la versión actual no es un hallazgo, ni un contenedor sin SDK ni eventos del SDK', () => {
    expect(sdk(event, installedSdk())).toEqual([]);
    expect(sdk({ ...ga4Event('x'), tagId: '1', firingTriggerId: ['10'] })).toEqual([]);
  });
});

describe('lo que no es un problema', () => {
  const ev = (name: string, overrides: Tag = {}): Tag => ({
    tagId: '1',
    ...ga4Event(name),
    firingTriggerId: [ALL_PAGES],
    ...overrides,
  });

  it('una variable nombrada en la nota de un tag ni falta ni está en uso', () => {
    const tag = [ev('compra', { notes: 'antes usaba {{X}}' })];
    expect(of(audit({ tag }), 'referencia-rota')).toEqual([]);
    const variable = [{ variableId: '1', name: 'X', type: 'c' }];
    expect(of(audit({ tag, variable }), 'variable-sin-uso')).toHaveLength(1);
  });

  it('lo que le falta a un tag en pausa no urge, y se dice todo lo que falta', () => {
    const broken = { firingTriggerId: ['99'], setupTag: [{ tagName: 'Z' }] };
    const evidence = expect.stringMatching(/triggers que no existen: 99.*tags que no existen: «Z»/);
    expect(of(audit({ tag: [ev('compra', broken)] }), 'referencia-rota')).toMatchObject([
      { severity: 'alta', evidence },
    ]);
    expect(of(audit({ tag: [ev('compra', { ...broken, paused: true })] }), 'referencia-rota')).toMatchObject([
      { severity: 'baja', evidence },
    ]);
  });

  it.each([
    ['lead', 'load'],
    ['chat', 'cart'],
    ['step_1', 'step_2'],
  ])('%s y %s son eventos distintos', (a, b) => {
    expect(of(audit({ tag: [ev(b)] }, known(a)), 'nombre-incoherente')).toEqual([]);
  });

  it('un error al escribir un nombre largo sí se marca', () => {
    expect(of(audit({ tag: [ev('purchse')] }, known('purchase')), 'nombre-incoherente')).toHaveLength(1);
  });

  it('actualizar el consentimiento no es definir su valor inicial', () => {
    const cookies = (command: string) => ({
      tag: [
        ev('compra'),
        {
          tagId: '2',
          name: 'Cookies',
          type: 'html',
          firingTriggerId: [ALL_PAGES],
          parameter: html(`<script>gtag('consent', '${command}', { ad_storage: 'denied' });</script>`),
        },
      ],
    });
    expect(of(audit(cookies('update')), 'consentimiento-sin-valor-inicial')).toHaveLength(1);
    expect(of(audit(cookies('default')), 'consentimiento-sin-valor-inicial')).toEqual([]);
  });

  it('el aviso de cookies no espera el consentimiento que él mismo define', () => {
    const tag = [{ tagId: '1', name: 'Cookiebot', type: 'cvt_1_2', firingTriggerId: [CONSENT_INIT] }];
    expect(of(audit({ tag }), 'consentimiento-sin-configurar')).toEqual([]);
  });

  it('un SDK más nuevo que el del plugin no se pide actualizar', () => {
    setSdkReleaseForTests({
      repository: 'prueba/sdk',
      commit: 'b'.repeat(40),
      version: '2.0.0',
      file: 'tracking-sdk.js',
      integrity: 'x',
    });
    expect(of(audit({ tag: [sdkTag(sdkUrl('3.0.0'))] }), 'sdk')).toEqual([]);
    expect(of(audit({ tag: [sdkTag(sdkUrl('1.0.0'))] }), 'sdk')).toHaveLength(1);
    setSdkReleaseForTests(null);
  });
});

describe('código de las variables', () => {
  const js = (javascript: string): Version => ({
    variable: [{ variableId: '1', name: 'dato', type: 'jsm', parameter: [template('javascript', javascript)] }],
  });
  it('marca lo riesgoso y lo que no se entiende, y calla con lo normal', () => {
    expect(of(audit(js('function() { return eval(location.hash); }')), 'javascript-riesgoso')).toMatchObject([
      { severity: 'alta', confidence: 'comprobado', entity: { kind: 'variable', name: 'dato' } },
    ]);
    expect(of(audit(js('function() { return ; ')), 'javascript-riesgoso')).toMatchObject([
      { confidence: 'por revisar' },
    ]);
    for (const fine of ['function() { return {{Page Path}}.length; }', '() => 1', 'function() { return 1; };\n'])
      expect(of(audit(js(fine)), 'javascript-riesgoso')).toEqual([]);
  });
});

describe('Knowledge', () => {
  const version: Version = { tag: [{ tagId: '1', ...ga4Event('registro_web'), firingTriggerId: [ALL_PAGES] }] };
  it('un evento que no está se marca por revisar; sin Knowledge no se afirma nada', () => {
    expect(of(audit(version, known('compra')), 'evento-fuera-de-knowledge')).toMatchObject([
      { confidence: 'por revisar' },
    ]);
    expect(of(audit(version, null), 'evento-fuera-de-knowledge')).toEqual([]);
    expect(of(audit(version, known()), 'evento-fuera-de-knowledge')).toEqual([]);
  });
});
