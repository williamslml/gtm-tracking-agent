/** Roles y alcance de los contenedores, y su detección sugerida. Sin navegador ni GTM reales. */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/lib/ssrf-guard.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/ssrf-guard.js')>()),
  assertPublicHttpUrl: vi.fn(async () => undefined),
}));
vi.mock('../src/browser/navigation-guard.js', () => ({
  newGuardedContext: vi.fn(async (browser: { newContext: () => Promise<unknown> }) => browser.newContext()),
  gotoPublicUrl: vi.fn(async (page: { goto: (url: string) => Promise<void> }, url: string) => page.goto(url)),
}));

import { gtmIdFromRequestUrl, pickLinkedRoutes, scanGtmContainers } from '../src/browser/container-scan.js';
import { registerProperty } from '../src/gtm/client.js';
import { classifyContainerContent, detectContainerRoles } from '../src/gtm/container-detection.js';
import {
  findBuilderConflicts,
  getContainerRole,
  isUrlInScope,
  needsTrackingSdk,
  normalizeRoutePattern,
  routePatternMatches,
  routePatternsOverlap,
  scopesIntersect,
  setContainerRole,
  type ContainerRoleRecord,
} from '../src/gtm/container-roles.js';
import {
  duplicateDestinations,
  findDuplicateDestinations,
  grantPlatformConsent,
  listPlatformConnections,
} from '../src/gtm/platform-consents.js';
import { listPropertyNotes, savePropertyNote } from '../src/store/properties.js';
import { redirectWatch } from './helpers/browser.js';

const CLIENT = 'Cliente';
const SESSION_EMAIL = 'persona@ejemplo.com';
const SDK_STYLES = { taggingStyles: ['sdk' as const] };

function record(
  propertyAlias: string,
  roles: ContainerRoleRecord['roles'] | null,
  scope: Partial<ContainerRoleRecord['scope']> = {},
  receivesFrom: string[] = []
): ContainerRoleRecord {
  return {
    propertyAlias,
    roles: roles ?? [],
    confirmed: roles !== null,
    confirmedAt: null,
    confirmedBy: null,
    scope: { type: scope.type ?? 'domain', host: scope.host ?? 'sitio.com', routes: scope.routes ?? [] },
    receivesFrom,
  };
}

let containers = 0;
async function insertProperty(alias: string, options: { baseUrl?: string; publicId?: string } = {}): Promise<void> {
  await registerProperty({
    alias,
    client: CLIENT,
    accountId: '1',
    containerId: String(++containers),
    baseUrl: options.baseUrl,
    containerPublicId: options.publicId,
  });
}

const uid = () => Math.random().toString(36).slice(2, 8);

describe('patrones de ruta y alcance', () => {
  it('normaliza patrones', () => {
    expect(normalizeRoutePattern('checkout/')).toBe('/checkout');
    expect(normalizeRoutePattern('/cuenta/*')).toBe('/cuenta/*');
    expect(normalizeRoutePattern('https://sitio.com/pago?x=1')).toBe('/pago');
    expect(() => normalizeRoutePattern('/a/*/b')).toThrow(/comodín/);
  });

  it('/cuenta/* cubre la ruta y lo que cuelga; /checkout solo esa ruta', () => {
    expect(routePatternMatches('/cuenta/*', '/cuenta')).toBe(true);
    expect(routePatternMatches('/cuenta/*', '/cuenta/datos')).toBe(true);
    expect(routePatternMatches('/cuenta/*', '/cuentas')).toBe(false);
    expect(routePatternMatches('/checkout', '/checkout/')).toBe(true);
    expect(routePatternMatches('/checkout', '/checkout/pago')).toBe(false);
  });

  it('detecta rutas que se pisan', () => {
    expect(routePatternsOverlap('/cuenta/*', '/cuenta/datos')).toBe(true);
    expect(routePatternsOverlap('/cuenta/*', '/cuenta/pedidos/*')).toBe(true);
    expect(routePatternsOverlap('/checkout', '/cuenta/*')).toBe(false);
  });

  it('isUrlInScope respeta host (sin www) y rutas', () => {
    const scope = { type: 'routes' as const, host: 'sitio.com', routes: ['/checkout'] };
    expect(isUrlInScope(scope, 'https://www.sitio.com/checkout')).toBe(true);
    expect(isUrlInScope(scope, 'https://sitio.com/')).toBe(false);
    expect(isUrlInScope(scope, 'https://otro.com/checkout')).toBe(false);
  });
});

describe('regla de conflicto: a lo sumo un constructor por ruta, gana el alcance más específico', () => {
  it('dos constructores de dominio sobre el mismo host chocan; dominio + rutas conviven', () => {
    expect(findBuilderConflicts([record('a', ['builder']), record('b', ['builder'])])).toHaveLength(1);
    expect(
      findBuilderConflicts([
        record('a', ['builder']),
        record('b', ['builder'], { type: 'routes', routes: ['/checkout'] }),
      ])
    ).toEqual([]);
    expect(findBuilderConflicts([record('a', ['builder']), record('b', ['builder'], { host: 'otro.com' })])).toEqual(
      []
    );
  });

  it('dos constructores con rutas que se pisan chocan', () => {
    const conflicts = findBuilderConflicts([
      record('a', ['builder'], { type: 'routes', routes: ['/cuenta/*'] }),
      record('b', ['builder'], { type: 'routes', routes: ['/cuenta/datos'] }),
    ]);
    expect(conflicts[0]).toContain('misma ruta');
  });

  it('setContainerRole rechaza un segundo constructor de dominio en el mismo host y acepta uno por rutas', async () => {
    const host = `${uid()}.com`;
    const [a, b] = [`roles-a-${uid()}`, `roles-b-${uid()}`];
    await insertProperty(a, { baseUrl: `https://${host}` });
    await insertProperty(b, { baseUrl: `https://${host}` });
    await setContainerRole(a, { roles: ['builder'], scope: { type: 'domain' } }, SESSION_EMAIL);

    await expect(setContainerRole(b, { roles: ['builder'], scope: { type: 'domain' } }, SESSION_EMAIL)).rejects.toThrow(
      /constructores de todo/
    );
    expect((await getContainerRole(b)).confirmed).toBe(false);
    const saved = await setContainerRole(
      b,
      { roles: ['builder'], scope: { type: 'routes', routes: ['/checkout'] } },
      SESSION_EMAIL
    );
    expect(saved).toMatchObject({
      roles: ['builder'],
      confirmed: true,
      confirmedBy: SESSION_EMAIL,
      scope: { type: 'routes', host, routes: ['/checkout'] },
    });
  });

  it('receivesFrom exige constructores confirmados, y si el constructor cambia de rol la relación se borra', async () => {
    const [builder, tracking] = [`roles-c-${uid()}`, `roles-t-${uid()}`];
    await insertProperty(builder, { baseUrl: `https://${uid()}.com` });
    await insertProperty(tracking);
    await expect(
      setContainerRole(tracking, { roles: ['tracking'], receivesFrom: [builder] }, SESSION_EMAIL)
    ).rejects.toThrow(/constructor confirmado/);

    await setContainerRole(builder, { roles: ['builder'] }, SESSION_EMAIL);
    expect(
      (await setContainerRole(tracking, { roles: ['tracking'], receivesFrom: [builder] }, SESSION_EMAIL)).receivesFrom
    ).toEqual([builder]);

    await setContainerRole(builder, { roles: [] }, SESSION_EMAIL);
    expect((await getContainerRole(tracking)).receivesFrom).toEqual([]);
  });
});

describe('roles editados a mano en las notas', () => {
  it('cambiar el rol, el alcance o el contenedor en la nota quita la confirmación hasta que la persona vuelva a darla', async () => {
    const alias = `nota-${uid()}`;
    await insertProperty(alias, { baseUrl: `https://${uid()}.com` });
    await setContainerRole(alias, { roles: ['tracking'] }, SESSION_EMAIL);
    const confirmed = listPropertyNotes().find((note) => note.alias === alias)!;

    for (const edit of [{ roles: ['builder' as const] }, { scopeHost: 'otro.com' }, { containerId: '999' }]) {
      savePropertyNote({ ...confirmed, ...edit });
      expect(await getContainerRole(alias)).toMatchObject({ confirmed: false, roles: [] });
    }
    savePropertyNote(confirmed);
    expect(await getContainerRole(alias)).toMatchObject({ confirmed: true, roles: ['tracking'] });
  });

  it('los constructores de otro cliente no chocan ni sirven como origen', async () => {
    const [a, b] = [`cli-a-${uid()}`, `cli-b-${uid()}`];
    await insertProperty(a, { baseUrl: 'https://compartido.com' });
    await registerProperty({
      alias: b,
      client: 'Otro cliente',
      accountId: '1',
      containerId: String(++containers),
      baseUrl: 'https://compartido.com',
    });
    await setContainerRole(a, { roles: ['builder'] }, SESSION_EMAIL);
    await expect(setContainerRole(b, { roles: ['tracking'], receivesFrom: [a] }, SESSION_EMAIL)).rejects.toThrow(
      /no es una propiedad conectada de este cliente/
    );
    await expect(setContainerRole(b, { roles: ['builder'] }, SESSION_EMAIL)).resolves.toMatchObject({
      roles: ['builder'],
    });
  });
});

describe('detección (solo sugiere)', () => {
  it('reconoce ids de gtm.js y elige rutas enlazadas del mismo origen', () => {
    expect(gtmIdFromRequestUrl('https://www.googletagmanager.com/gtm.js?id=gtm-abc12&l=dataLayer')).toBe('GTM-ABC12');
    expect(gtmIdFromRequestUrl('https://www.googletagmanager.com/gtag/js?id=G-1')).toBeNull();
    expect(
      pickLinkedRoutes(
        'https://sitio.com/',
        ['https://sitio.com/a', 'https://sitio.com/a#x', '/b', 'https://otro.com/c'],
        3
      )
    ).toEqual(['https://sitio.com/a', 'https://sitio.com/b']);
  });

  it('scanGtmContainers junta ids de las peticiones y de window.google_tag_manager', async () => {
    const makePage = (requests: string[], windowKeys: string[]) => {
      const handlers: Array<(request: { url: () => string }) => void> = [];
      return {
        on: vi.fn((_event: string, handler: (request: { url: () => string }) => void) => handlers.push(handler)),
        goto: vi.fn(async () => requests.forEach((url) => handlers.forEach((handler) => handler({ url: () => url })))),
        waitForLoadState: vi.fn(async () => undefined),
        evaluate: vi.fn().mockResolvedValueOnce(windowKeys).mockResolvedValueOnce(['https://sitio.com/checkout']),
        close: vi.fn(async () => undefined),
      };
    };
    const home = makePage(['https://www.googletagmanager.com/gtm.js?id=GTM-AAA'], ['GTM-AAA', 'GTM-BBB', 'dataLayer']);
    const checkout = makePage(['https://www.googletagmanager.com/gtm.js?id=GTM-AAA'], []);
    const context = {
      ...redirectWatch(),
      addInitScript: vi.fn(async () => undefined),
      route: vi.fn(async () => undefined),
      newPage: vi.fn().mockResolvedValueOnce(home).mockResolvedValueOnce(checkout),
    };
    const browser = { newContext: vi.fn(async () => context), close: vi.fn(async () => undefined) };

    const pages = await scanGtmContainers(['https://sitio.com/'], {
      discoverLinks: 3,
      launchBrowser: vi.fn(async () => browser) as never,
    });

    expect(pages).toEqual([
      { url: 'https://sitio.com/', path: '/', containerIds: ['GTM-AAA', 'GTM-BBB'], platforms: [] },
      { url: 'https://sitio.com/checkout', path: '/checkout', containerIds: ['GTM-AAA'], platforms: [] },
    ]);
    expect(context.route).toHaveBeenCalledWith('**/*', expect.any(Function));
    expect(browser.close).toHaveBeenCalled();
  });

  it('clasifica el contenido: Custom HTML que arma eventos es constructor, plantillas de plataforma son tracking', () => {
    expect(
      classifyContainerContent([
        { type: 'html', parameter: [{ key: 'html', value: '<script>dataLayer.push({event:"x"})</script>' }] },
      ])
    ).toMatchObject({ builderSignals: 1, trackingSignals: 0 });
    expect(
      classifyContainerContent([
        { type: 'gaawe' },
        { type: 'html', parameter: [{ key: 'html', value: '<script>fbq("track")</script>' }] },
      ])
    ).toMatchObject({ builderSignals: 0, trackingSignals: 2 });
  });

  it('sugiere constructor de dominio, tracking por rutas y no gestionado, sin guardar nada', async () => {
    const host = `${uid()}.com`;
    const [builder, tracking] = [`det-b-${uid()}`, `det-t-${uid()}`];
    await insertProperty(builder, { baseUrl: `https://${host}`, publicId: 'GTM-BUILD' });
    await insertProperty(tracking, { baseUrl: `https://${host}`, publicId: 'GTM-TRACK' });
    const scan = vi.fn(async () => [
      {
        url: `https://${host}/`,
        path: '/',
        containerIds: ['GTM-BUILD', 'GTM-OTRO'],
        platforms: [{ platform: 'ga4', id: 'G-DOS' }],
      },
      {
        url: `https://${host}/checkout`,
        path: '/checkout',
        containerIds: ['GTM-BUILD', 'GTM-TRACK'],
        platforms: [
          { platform: 'ga4', id: 'G-DOS' },
          { platform: 'meta', id: '123' },
        ],
      },
    ]);
    await grantPlatformConsent({
      propertyAlias: tracking,
      platform: 'ga4',
      platformId: 'G-DOS',
      consentedBy: SESSION_EMAIL,
    });
    const readTags = vi.fn(async (alias: string) =>
      alias === builder
        ? [{ type: 'html', parameter: [{ key: 'html', value: '<script>window.tracker.registerEvent({})</script>' }] }]
        : [{ type: 'gaawe' }, { type: 'awct' }]
    );

    const result = await detectContainerRoles(CLIENT, [`https://${host}/`], {}, { scan, readTags });

    const byId = Object.fromEntries(result.containers.map((container) => [container.containerPublicId, container]));
    expect(byId['GTM-BUILD']).toMatchObject({
      propertyAlias: builder,
      suggestedRoles: ['builder'],
      scope: { type: 'domain', host },
    });
    expect(byId['GTM-TRACK']).toMatchObject({
      propertyAlias: tracking,
      suggestedRoles: ['tracking'],
      scope: { type: 'routes', routes: ['/checkout'] },
      receivesFrom: [builder],
    });
    expect(byId['GTM-OTRO']).toMatchObject({
      propertyAlias: null,
      managed: false,
      suggestedRoles: [],
      reasons: ['Detectado en el sitio, no gestionado por GTM Tracking Agent.'],
    });
    // IDs de destino: G-DOS en todas las páginas (dominio), el píxel solo en /checkout.
    const ga4 = result.platforms.find((item) => item.platformId === 'G-DOS')!;
    expect(ga4).toMatchObject({
      platform: 'ga4',
      loadsOn: ['/', '/checkout'],
      scope: { type: 'domain' },
      managedBy: [tracking],
    });
    expect(result.platforms.find((item) => item.platformId === '123')).toMatchObject({
      scope: { type: 'routes', routes: ['/checkout'] },
      managedBy: [],
    });
    // Solo avisa del MISMO ID que puede recibir doble: G-DOS con GTM-OTRO (no gestionado) en la portada.
    expect(result.warnings.some((warning) => warning.includes('GTM-OTRO') && warning.includes('G-DOS'))).toBe(true);
    expect(result.warnings.some((warning) => warning.includes('123'))).toBe(false);
    expect((await getContainerRole(builder)).confirmed).toBe(false);
  });

  it('si no se pudo leer el contenedor, no sugiere un rol aunque sea el único', async () => {
    const host = `${uid()}.com`;
    await insertProperty(`det-fallo-${uid()}`, { baseUrl: `https://${host}`, publicId: 'GTM-FALLO' });
    const scan = async () => [{ url: `https://${host}/`, path: '/', containerIds: ['GTM-FALLO'], platforms: [] }];
    const readTags = async () => Promise.reject(new Error('sin respuesta'));
    const { containers } = await detectContainerRoles(CLIENT, [`https://${host}/`], {}, { scan, readTags });
    expect(containers[0]).toMatchObject({ managed: true, suggestedRoles: [] });
    expect(containers[0]!.reasons[0]).toMatch(/No se pudo leer/);
  });

  it('la misma ruta en dos subdominios no se confunde', async () => {
    const host = `${uid()}.com`;
    const page = (at: string, path: string, ...containerIds: string[]) => ({
      url: `https://${at}${path}`,
      path,
      containerIds,
      platforms: [],
    });
    const scan = async () => [
      page(host, '/', 'GTM-TODO', 'GTM-WWW'),
      page(host, '/planes', 'GTM-TODO', 'GTM-WWW', 'GTM-RUTA'),
      page(`blog.${host}`, '/', 'GTM-TODO', 'GTM-BLOG'),
    ];
    const { containers } = await detectContainerRoles(
      CLIENT,
      [`https://${host}/`],
      {},
      { scan, readTags: async () => [] }
    );
    const scopeOf = (id: string) => containers.find((item) => item.containerPublicId === id)!.scope;
    expect(scopeOf('GTM-TODO')).toEqual({ type: 'domain', host, routes: [] });
    expect(scopeOf('GTM-WWW')).toEqual({ type: 'domain', host, routes: [] });
    expect(scopeOf('GTM-BLOG')).toEqual({ type: 'subdomain', host: `blog.${host}`, routes: [] });
    expect(scopeOf('GTM-RUTA')).toEqual({ type: 'routes', host, routes: ['/planes'] });
  });

  it('un contenedor solo en el sitio se sugiere como constructor, pero sigue sin confirmar', async () => {
    const host = `${uid()}.com`;
    const alias = `det-solo-${uid()}`;
    await insertProperty(alias, { baseUrl: `https://${host}`, publicId: 'GTM-SOLO' });
    const result = await detectContainerRoles(
      CLIENT,
      [`https://${host}/`],
      {},
      {
        scan: vi.fn(async () => [{ url: `https://${host}/`, path: '/', containerIds: ['GTM-SOLO'], platforms: [] }]),
        readTags: vi.fn(async () => [{ type: 'gaawe' }]),
      }
    );
    // Solo en el sitio y con tags de plataforma: arma los eventos y también los envía.
    expect(result.containers[0]).toMatchObject({
      suggestedRoles: ['builder', 'tracking'],
      receivesFrom: [alias],
      currentRoleConfirmed: false,
    });
    expect(result.containers[0]!.reasons[0]).toBe('Es el único contenedor del sitio.');
  });
});

describe('alcance por subdominio', () => {
  it('*.sitio.com cubre los subdominios, no el dominio', () => {
    const wildcard = { type: 'subdomain' as const, host: '*.sitio.com', routes: [] };
    expect(isUrlInScope(wildcard, 'https://blog.sitio.com/')).toBe(true);
    expect(isUrlInScope(wildcard, 'https://sitio.com/')).toBe(false);
  });

  it('dos constructores del mismo subdominio (o un comodín que lo cubre) chocan', () => {
    expect(
      findBuilderConflicts([
        record('a', ['builder'], { type: 'subdomain', host: '*.sitio.com' }),
        record('b', ['builder'], { type: 'subdomain', host: 'shop.sitio.com' }),
      ])
    ).toHaveLength(1);
    expect(
      findBuilderConflicts([
        record('a', ['builder'], { type: 'subdomain', host: 'blog.sitio.com' }),
        record('b', ['builder'], { type: 'subdomain', host: 'shop.sitio.com' }),
      ])
    ).toEqual([]);
  });

  it('scopesIntersect cruza tipos: el dominio cubre sus subdominios y sus rutas', () => {
    const domain = { type: 'domain' as const, host: 'sitio.com', routes: [] };
    expect(scopesIntersect(domain, { type: 'routes', host: 'shop.sitio.com', routes: ['/pago'] })).toBe(true);
    expect(
      scopesIntersect(
        { type: 'subdomain', host: '*.sitio.com', routes: [] },
        { type: 'routes', host: 'sitio.com', routes: ['/'] }
      )
    ).toBe(false);
    expect(
      scopesIntersect(
        { type: 'routes', host: 'sitio.com', routes: ['/a'] },
        { type: 'routes', host: 'sitio.com', routes: ['/b'] }
      )
    ).toBe(false);
  });
});

describe('alcance de las conexiones de plataformas', () => {
  it('guarda el alcance propio y solo avisa del MISMO ID desde dos contenedores', async () => {
    const orgHost = `${uid()}.com`;
    const [tracking1, tracking2] = [`plat-t1-${uid()}`, `plat-t2-${uid()}`];
    await insertProperty(tracking1, { baseUrl: `https://${orgHost}` });
    await insertProperty(tracking2, { baseUrl: `https://${orgHost}` });

    // Dos GA4 distintos en el mismo contenedor: normal, sin aviso.
    await grantPlatformConsent({
      propertyAlias: tracking1,
      platform: 'ga4',
      platformId: 'G-TIENDA',
      consentedBy: SESSION_EMAIL,
    });
    const checkout = await grantPlatformConsent({
      propertyAlias: tracking1,
      platform: 'ga4',
      platformId: 'G-PAGO',
      scope: { type: 'routes', routes: ['/checkout'] },
      consentedBy: SESSION_EMAIL,
    });
    expect(checkout.scope).toEqual({ type: 'routes', host: null, routes: ['/checkout'] });

    const connections = (await listPlatformConnections(CLIENT)).filter((item) =>
      [tracking1, tracking2].includes(item.propertyAlias)
    );
    expect(connections.map((item) => [item.platformId, item.inheritsContainerScope]).sort()).toEqual([
      ['G-PAGO', false],
      ['G-TIENDA', true],
    ]);
    expect(findDuplicateDestinations(connections)).toEqual([]);

    // El mismo G-TIENDA desde otro contenedor en el mismo dominio: cuenta doble.
    await grantPlatformConsent({
      propertyAlias: tracking2,
      platform: 'ga4',
      platformId: 'G-TIENDA',
      consentedBy: SESSION_EMAIL,
    });
    const again = (await listPlatformConnections(CLIENT)).filter((item) =>
      [tracking1, tracking2].includes(item.propertyAlias)
    );
    const duplicates = findDuplicateDestinations(again);
    expect(duplicates).toHaveLength(1);
    expect(duplicates[0]).toContain('se cuenta dos veces');
    // La auditoría reconoce la propiedad por esta frase.
    expect(duplicates[0]).toMatch(new RegExp(` desde ${tracking1} y desde ${tracking2} en `));
    expect(duplicateDestinations(again)).toEqual([{ propertyAliases: [tracking1, tracking2], message: duplicates[0] }]);
  });

  it('valida el alcance propio y avisa del destino repetido sin bloquear', async () => {
    const host = `${uid()}.com`;
    const [a, b] = [`plat-a-${uid()}`, `plat-b-${uid()}`];
    await insertProperty(a, { baseUrl: `https://${host}` });
    await insertProperty(b, { baseUrl: `https://${host}` });
    const grant = (
      propertyAlias: string,
      scope: { type: 'domain' | 'subdomain' | 'routes'; host?: string; routes?: string[] }
    ) =>
      grantPlatformConsent({
        propertyAlias,
        platform: 'clarity',
        platformId: 'abc',
        scope,
        consentedBy: SESSION_EMAIL,
      });

    await expect(grant(a, { type: 'routes', routes: [] })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(await listPlatformConnections(CLIENT)).toEqual([]);
    await grant(a, { type: 'subdomain', host: `*.${host}` });
    expect(findDuplicateDestinations(await listPlatformConnections(CLIENT))).toEqual([]);
    await grant(b, { type: 'domain', host });
    expect(findDuplicateDestinations(await listPlatformConnections(CLIENT))[0]).toContain('abc recibe eventos desde');
  });
});

describe('roles no exclusivos', () => {
  async function pair(prefix: string) {
    const host = `${uid()}.com`;
    const aliases = [0, 1, 2].map((index) => `${prefix}-${index}-${uid()}`);
    for (const alias of aliases) await insertProperty(alias, { baseUrl: `https://${host}` });
    return { host, aliases };
  }

  it('solo constructor: lleva el SDK y no recibe de nadie', async () => {
    const {
      aliases: [a],
    } = await pair('solo-b');
    const saved = await setContainerRole(a!, { roles: ['builder'] }, SESSION_EMAIL);
    expect(saved).toMatchObject({ roles: ['builder'], receivesFrom: [] });
    expect(needsTrackingSdk(saved, SDK_STYLES)).toBe(true);
  });

  it('solo tracking: no lleva el SDK; no puede recibir de sí misma', async () => {
    const {
      aliases: [a],
    } = await pair('solo-t');
    await expect(setContainerRole(a!, { roles: ['tracking'], receivesFrom: [a!] }, SESSION_EMAIL)).rejects.toThrow(
      /también tiene que tener el rol constructor/
    );
    const saved = await setContainerRole(a!, { roles: ['tracking'] }, SESSION_EMAIL);
    expect(needsTrackingSdk(saved, SDK_STYLES)).toBe(false);
  });

  it('constructor y tracking en el mismo contenedor: recibe de sí misma y lleva el SDK', async () => {
    const {
      aliases: [a],
    } = await pair('ambos');
    const saved = await setContainerRole(a!, { roles: ['tracking', 'builder'], receivesFrom: [a!] }, SESSION_EMAIL);
    expect(saved).toMatchObject({ roles: ['builder', 'tracking'], receivesFrom: [a] });
    expect(needsTrackingSdk(saved, SDK_STYLES)).toBe(true);
  });

  it('constructor → tracking en dos contenedores, y varios tracking de un mismo constructor', async () => {
    const {
      aliases: [builder, t1, t2],
    } = await pair('varios');
    await setContainerRole(builder!, { roles: ['builder'] }, SESSION_EMAIL);
    await setContainerRole(t1!, { roles: ['tracking'], receivesFrom: [builder!] }, SESSION_EMAIL);
    await setContainerRole(t2!, { roles: ['tracking'], receivesFrom: [builder!] }, SESSION_EMAIL);
    const records = await Promise.all([builder!, t1!, t2!].map(getContainerRole));
    expect(records.map((item) => item.receivesFrom)).toEqual([[], [builder], [builder]]);
  });

  it('la regla de un constructor por ruta aplica aunque el otro también sea tracking', async () => {
    const {
      aliases: [a, b],
    } = await pair('choque');
    await setContainerRole(a!, { roles: ['builder', 'tracking'], receivesFrom: [a!] }, SESSION_EMAIL);
    await expect(setContainerRole(b!, { roles: ['builder'] }, SESSION_EMAIL)).rejects.toThrow(/constructores de todo/);
    // Un segundo contenedor solo de tracking en el mismo dominio no choca.
    expect((await setContainerRole(b!, { roles: ['tracking'], receivesFrom: [a!] }, SESSION_EMAIL)).roles).toEqual([
      'tracking',
    ]);
  });

  it('confirmado sin roles = no gestionado: el SDK no aplica', async () => {
    const {
      aliases: [a],
    } = await pair('ninguno');
    const saved = await setContainerRole(a!, { roles: [] }, SESSION_EMAIL);
    expect(saved).toMatchObject({ roles: [], confirmed: true });
    expect(needsTrackingSdk(saved, SDK_STYLES)).toBe(false);
  });
});

describe('needsTrackingSdk: rol confirmado y estilo sdk, los dos', () => {
  const NATIVE_ONLY = { taggingStyles: ['native' as const] };
  const HYBRID = { taggingStyles: ['sdk' as const, 'native' as const] };

  it('constructor confirmado: solo si admite sdk', () => {
    expect(needsTrackingSdk(record('x', ['builder']), SDK_STYLES)).toBe(true);
    expect(needsTrackingSdk(record('x', ['builder']), HYBRID)).toBe(true);
    expect(needsTrackingSdk(record('x', ['builder']), NATIVE_ONLY)).toBe(false);
    expect(needsTrackingSdk(record('x', ['builder', 'tracking']), NATIVE_ONLY)).toBe(false);
  });

  it('sin rol confirmado o sin constructor: nunca, aunque admita sdk', () => {
    expect(needsTrackingSdk(record('x', null), SDK_STYLES)).toBe(false);
    expect(needsTrackingSdk(record('x', ['tracking']), SDK_STYLES)).toBe(false);
    expect(needsTrackingSdk(record('x', []), SDK_STYLES)).toBe(false);
  });
});
