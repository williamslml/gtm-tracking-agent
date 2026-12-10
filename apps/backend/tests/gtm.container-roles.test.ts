/**
 * Roles y alcance de los contenedores (gtm/container-roles.ts), migración de
 * los pares 1:1 (drizzle/0051_container_roles.sql), detección sugerida
 * (gtm/container-detection.ts, browser/container-scan.ts) y rutas HTTP
 * (gtm/container-role-routes.ts). Sin navegador ni GTM reales.
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';

vi.mock('../src/gtm/sdk-install-and-publish.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/gtm/sdk-install-and-publish.js')>()),
  installAndPublishTrackingSdk: vi.fn(async () => ({ status: 'already-installed', tagId: 'tag-sdk' })),
}));
vi.mock('../src/lib/ssrf-guard.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/ssrf-guard.js')>()),
  assertPublicHttpUrl: vi.fn(async () => undefined),
}));
vi.mock('../src/browser/navigation-guard.js', () => ({
  newGuardedContext: vi.fn(async (browser: { newContext: () => Promise<unknown> }) => browser.newContext()),
  gotoPublicUrl: vi.fn(async (page: { goto: (url: string) => Promise<void> }, url: string) => page.goto(url)),
}));

import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import {
  gtmProperties,
  gtmPropertyRelations,
  gtmPropertyRoles,
  member,
  organization,
  propertyAccess,
  session,
  tagPlacementPolicies,
  tagPlacementPolicyPairs,
  user,
} from '../src/db/schema.js';
import { buildServer } from '../src/server.js';
import {
  findBuilderConflicts,
  getContainerRole,
  isUrlInScope,
  normalizeRoutePattern,
  resolveBuilderForUrl,
  routePatternMatches,
  routePatternsOverlap,
  setContainerRole,
  type ContainerRoleRecord,
  needsTrackingSdk,
  roleChangeAffectsSdk,
  trackersOf,
} from '../src/gtm/container-roles.js';
import { classifyContainerContent, detectContainerRoles } from '../src/gtm/container-detection.js';
import { findDuplicateDestinations, grantPlatformConsent, listOrganizationPlatformConnections, selectConnectionsForUrl } from '../src/gtm/platform-consents.js';
import { scopesIntersect } from '../src/gtm/container-roles.js';
import { gtmIdFromRequestUrl, pickLinkedRoutes, scanGtmContainers } from '../src/browser/container-scan.js';
import { installAndPublishTrackingSdk } from '../src/gtm/sdk-install-and-publish.js';

const ORG_ID = 'org-container-roles-test';
const SESSION_EMAIL = 'test-container-roles@ejemplo.com';
let AUTH_HEADERS: { cookie: string };
let SESSION_USER_ID: string;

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

async function insertProperty(
  alias: string,
  options: { baseUrl?: string; publicId?: string; role?: 'viewer' | 'editor' | 'approver' } = {}
): Promise<void> {
  await db.insert(gtmProperties).values({
    alias,
    accountId: `acc-${alias}`,
    containerId: `cont-${alias}`,
    credentialsRef: 'ref',
    organizationId: ORG_ID,
    baseUrl: options.baseUrl ?? null,
    containerPublicId: options.publicId ?? null,
  });
  await db.insert(propertyAccess).values({
    id: randomUUID(),
    propertyAlias: alias,
    organizationId: ORG_ID,
    userId: SESSION_USER_ID,
    role: options.role ?? 'approver',
    createdAt: new Date(),
  });
}

async function loginAs(email: string): Promise<{ cookie: string }> {
  const app = buildServer();
  const response = await app.inject({
    method: 'POST',
    url: '/api/auth/sign-up/email',
    headers: { 'content-type': 'application/json' },
    payload: { email, password: 'contraseña-de-test-123', name: 'Test', username: `user_${randomUUID().replace(/-/g, '').slice(0, 12)}` },
  });
  const setCookie = response.headers['set-cookie'];
  const cookieHeader = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  return { cookie: cookieHeader!.split(';')[0]! };
}

const uid = () => Math.random().toString(36).slice(2, 8);

beforeAll(async () => {
  AUTH_HEADERS = await loginAs(SESSION_EMAIL);
  const [sessionUser] = await db.select().from(user).where(eq(user.email, SESSION_EMAIL));
  SESSION_USER_ID = sessionUser!.id;
  await db.insert(organization).values({ id: ORG_ID, name: 'Org roles', slug: ORG_ID, createdAt: new Date() });
  await db.update(session).set({ activeOrganizationId: ORG_ID }).where(eq(session.userId, SESSION_USER_ID));
  await db.insert(member).values({ id: 'member-container-roles', organizationId: ORG_ID, userId: SESSION_USER_ID, role: 'member', createdAt: new Date() });
});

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
    expect(findBuilderConflicts([record('a', ['builder']), record('b', ['builder'], { type: 'routes', routes: ['/checkout'] })])).toEqual([]);
    expect(findBuilderConflicts([record('a', ['builder']), record('b', ['builder'], { host: 'otro.com' })])).toEqual([]);
  });

  it('dos constructores con rutas que se pisan chocan', () => {
    const conflicts = findBuilderConflicts([
      record('a', ['builder'], { type: 'routes', routes: ['/cuenta/*'] }),
      record('b', ['builder'], { type: 'routes', routes: ['/cuenta/datos'] }),
    ]);
    expect(conflicts[0]).toContain('misma ruta');
  });

  it('resolveBuilderForUrl prefiere el constructor por rutas', () => {
    const records = [record('dominio', ['builder']), record('checkout', ['builder'], { type: 'routes', routes: ['/checkout'] })];
    expect(resolveBuilderForUrl(records, 'https://sitio.com/checkout')).toBe('checkout');
    expect(resolveBuilderForUrl(records, 'https://sitio.com/')).toBe('dominio');
    expect(resolveBuilderForUrl(records, 'https://otro.com/')).toBeNull();
  });

  it('setContainerRole rechaza un segundo constructor de dominio en el mismo host y acepta uno por rutas', async () => {
    const host = `${uid()}.com`;
    const [a, b] = [`roles-a-${uid()}`, `roles-b-${uid()}`];
    await insertProperty(a, { baseUrl: `https://${host}` });
    await insertProperty(b, { baseUrl: `https://${host}` });
    await setContainerRole(a, { roles: ['builder'], scope: { type: 'domain' } }, SESSION_EMAIL);

    await expect(setContainerRole(b, { roles: ['builder'], scope: { type: 'domain' } }, SESSION_EMAIL)).rejects.toThrow(/constructores de todo/);
    const saved = await setContainerRole(b, { roles: ['builder'], scope: { type: 'routes', routes: ['/checkout'] } }, SESSION_EMAIL);
    expect(saved).toMatchObject({ roles: ['builder'], confirmed: true, confirmedBy: SESSION_EMAIL, scope: { type: 'routes', host, routes: ['/checkout'] } });
  });

  it('receivesFrom exige constructores confirmados, y si el constructor cambia de rol la relación se borra', async () => {
    const [builder, tracking] = [`roles-c-${uid()}`, `roles-t-${uid()}`];
    await insertProperty(builder, { baseUrl: `https://${uid()}.com` });
    await insertProperty(tracking);
    await expect(setContainerRole(tracking, { roles: ['tracking'], receivesFrom: [builder] }, SESSION_EMAIL)).rejects.toThrow(/constructor confirmado/);

    await setContainerRole(builder, { roles: ['builder'] }, SESSION_EMAIL);
    expect((await setContainerRole(tracking, { roles: ['tracking'], receivesFrom: [builder] }, SESSION_EMAIL)).receivesFrom).toEqual([builder]);

    await setContainerRole(builder, { roles: [] }, SESSION_EMAIL);
    expect((await getContainerRole(tracking)).receivesFrom).toEqual([]);
  });
});

describe('migración de los pares 1:1 (0051_container_roles.sql)', () => {
  it('custom HTML pasa a constructor, listener a tracking, con la relación y el dominio de su base_url, confirmados', async () => {
    const orgId = `org-migracion-${uid()}`;
    const [html, listener] = [`mig-html-${uid()}`, `mig-listener-${uid()}`];
    await db.insert(organization).values({ id: orgId, name: 'Org migración', slug: orgId, createdAt: new Date() });
    await db.insert(gtmProperties).values([
      { alias: html, accountId: 'a', containerId: `c-${html}`, credentialsRef: 'r', organizationId: orgId, baseUrl: 'https://www.Tienda.com/inicio' },
      { alias: listener, accountId: 'a', containerId: `c-${listener}`, credentialsRef: 'r', organizationId: orgId, baseUrl: 'https://tienda.com' },
    ]);
    await db.insert(tagPlacementPolicies).values({ organizationId: orgId, mode: 'split_by_type', updatedAt: new Date(1_800_000_000_000) });
    await db.insert(tagPlacementPolicyPairs).values({ organizationId: orgId, position: 0, customHtmlProperty: html, listenerProperty: listener });

    const migration = readFileSync(new URL('../drizzle/0051_container_roles.sql', import.meta.url), 'utf8');
    for (const statement of migration.split('--> statement-breakpoint')) {
      const sql = statement.replace(/^\s*--.*$/gm, '').trim();
      if (sql.startsWith('INSERT')) db.$client.exec(sql);
    }

    const [htmlRole] = await db.select().from(gtmPropertyRoles).where(eq(gtmPropertyRoles.propertyAlias, html));
    const [listenerRole] = await db.select().from(gtmPropertyRoles).where(eq(gtmPropertyRoles.propertyAlias, listener));
    expect(htmlRole).toMatchObject({ builder: true, tracking: false, scopeType: 'domain', scopeHost: 'www.tienda.com', confirmedBy: 'tag_placement_policy_pairs' });
    expect(htmlRole!.roleConfirmedAt?.getTime()).toBe(1_800_000_000_000);
    expect(listenerRole).toMatchObject({ builder: false, tracking: true, scopeHost: 'tienda.com' });
    const relations = await db.select().from(gtmPropertyRelations).where(eq(gtmPropertyRelations.trackingAlias, listener));
    expect(relations).toEqual([{ trackingAlias: listener, builderAlias: html }]);
    // El SQL guarda el host como venía (con www); la app lo normaliza al leer y al guardar.
    expect((await getContainerRole(html)).confirmed).toBe(true);
  });
});

describe('detección (solo sugiere)', () => {
  it('reconoce ids de gtm.js y elige rutas enlazadas del mismo origen', () => {
    expect(gtmIdFromRequestUrl('https://www.googletagmanager.com/gtm.js?id=gtm-abc12&l=dataLayer')).toBe('GTM-ABC12');
    expect(gtmIdFromRequestUrl('https://www.googletagmanager.com/gtag/js?id=G-1')).toBeNull();
    expect(pickLinkedRoutes('https://sitio.com/', ['https://sitio.com/a', 'https://sitio.com/a#x', '/b', 'https://otro.com/c'], 3)).toEqual([
      'https://sitio.com/a',
      'https://sitio.com/b',
    ]);
  });

  it('scanGtmContainers junta ids de las peticiones y de window.google_tag_manager', async () => {
    const makePage = (requests: string[], windowKeys: string[]) => {
      const handlers: Array<(request: { url: () => string }) => void> = [];
      return {
        on: vi.fn((_event: string, handler: (request: { url: () => string }) => void) => handlers.push(handler)),
        goto: vi.fn(async () => requests.forEach((url) => handlers.forEach((handler) => handler({ url: () => url })))),
        waitForLoadState: vi.fn(async () => undefined),
        evaluate: vi
          .fn()
          .mockResolvedValueOnce(windowKeys)
          .mockResolvedValueOnce(['https://sitio.com/checkout']),
        close: vi.fn(async () => undefined),
      };
    };
    const home = makePage(['https://www.googletagmanager.com/gtm.js?id=GTM-AAA'], ['GTM-AAA', 'GTM-BBB', 'dataLayer']);
    const checkout = makePage(['https://www.googletagmanager.com/gtm.js?id=GTM-AAA'], []);
    const context = { newPage: vi.fn().mockResolvedValueOnce(home).mockResolvedValueOnce(checkout) };
    const browser = { newContext: vi.fn(async () => context), close: vi.fn(async () => undefined) };

    const pages = await scanGtmContainers(['https://sitio.com/'], { discoverLinks: 3, launchBrowser: vi.fn(async () => browser) as never });

    expect(pages).toEqual([
      { url: 'https://sitio.com/', path: '/', containerIds: ['GTM-AAA', 'GTM-BBB'], platforms: [] },
      { url: 'https://sitio.com/checkout', path: '/checkout', containerIds: ['GTM-AAA'], platforms: [] },
    ]);
    expect(browser.close).toHaveBeenCalled();
  });

  it('clasifica el contenido: Custom HTML que arma eventos es constructor, plantillas de plataforma son tracking', () => {
    expect(classifyContainerContent([{ type: 'html', parameter: [{ key: 'html', value: '<script>dataLayer.push({event:"x"})</script>' }] }])).toMatchObject({ builderSignals: 1, trackingSignals: 0 });
    expect(classifyContainerContent([{ type: 'gaawe' }, { type: 'html', parameter: [{ key: 'html', value: '<script>fbq("track")</script>' }] }])).toMatchObject({ builderSignals: 0, trackingSignals: 2 });
  });

  it('sugiere constructor de dominio, tracking por rutas y no gestionado, sin guardar nada', async () => {
    const host = `${uid()}.com`;
    const [builder, tracking] = [`det-b-${uid()}`, `det-t-${uid()}`];
    await insertProperty(builder, { baseUrl: `https://${host}`, publicId: 'GTM-BUILD' });
    await insertProperty(tracking, { baseUrl: `https://${host}`, publicId: 'GTM-TRACK' });
    const scan = vi.fn(async () => [
      { url: `https://${host}/`, path: '/', containerIds: ['GTM-BUILD', 'GTM-OTRO'], platforms: [{ platform: 'ga4', id: 'G-DOS' }] },
      { url: `https://${host}/checkout`, path: '/checkout', containerIds: ['GTM-BUILD', 'GTM-TRACK'], platforms: [{ platform: 'ga4', id: 'G-DOS' }, { platform: 'meta', id: '123' }] },
    ]);
    await grantPlatformConsent({ propertyAlias: tracking, platform: 'ga4', platformId: 'G-DOS', userId: SESSION_USER_ID });
    const readTags = vi.fn(async (alias: string) =>
      alias === builder
        ? [{ type: 'html', parameter: [{ key: 'html', value: '<script>window.tracker.registerEvent({})</script>' }] }]
        : [{ type: 'gaawe' }, { type: 'awct' }]
    );

    const result = await detectContainerRoles(ORG_ID, [`https://${host}/`], { scan, readTags });

    const byId = Object.fromEntries(result.containers.map((container) => [container.containerPublicId, container]));
    expect(byId['GTM-BUILD']).toMatchObject({ propertyAlias: builder, suggestedRoles: ['builder'], scope: { type: 'domain', host } });
    expect(byId['GTM-TRACK']).toMatchObject({ propertyAlias: tracking, suggestedRoles: ['tracking'], scope: { type: 'routes', routes: ['/checkout'] }, receivesFrom: [builder] });
    expect(byId['GTM-OTRO']).toMatchObject({ propertyAlias: null, managed: false, suggestedRoles: [], reasons: ['Detectado en el sitio, no gestionado por GTM Tracking Agent.'] });
    // IDs de destino: G-DOS en todas las páginas (dominio), el píxel solo en /checkout.
    const ga4 = result.platforms.find((item) => item.platformId === 'G-DOS')!;
    expect(ga4).toMatchObject({ platform: 'ga4', loadsOn: ['/', '/checkout'], scope: { type: 'domain' }, managedBy: [tracking] });
    expect(result.platforms.find((item) => item.platformId === '123')).toMatchObject({ scope: { type: 'routes', routes: ['/checkout'] }, managedBy: [] });
    // Solo avisa del MISMO ID que puede recibir doble: G-DOS con GTM-OTRO (no gestionado) en la portada.
    expect(result.warnings.some((warning) => warning.includes('GTM-OTRO') && warning.includes('G-DOS'))).toBe(true);
    expect(result.warnings.some((warning) => warning.includes('123'))).toBe(false);
    expect((await getContainerRole(builder)).confirmed).toBe(false);
  });

  it('un contenedor solo en el sitio se sugiere como constructor, pero sigue sin confirmar', async () => {
    const host = `${uid()}.com`;
    const alias = `det-solo-${uid()}`;
    await insertProperty(alias, { baseUrl: `https://${host}`, publicId: 'GTM-SOLO' });
    const result = await detectContainerRoles(ORG_ID, [`https://${host}/`], {
      scan: vi.fn(async () => [{ url: `https://${host}/`, path: '/', containerIds: ['GTM-SOLO'], platforms: [] }]),
      readTags: vi.fn(async () => [{ type: 'gaawe' }]),
    });
    // Solo en el sitio y con tags de plataforma: arma los eventos y también los envía.
    expect(result.containers[0]).toMatchObject({ suggestedRoles: ['builder', 'tracking'], receivesFrom: [alias], currentRoleConfirmed: false });
    expect(result.containers[0]!.reasons[0]).toBe('Es el único contenedor del sitio.');
  });
});

describe('rutas HTTP de rol y alcance', () => {
  it('viewer lee pero no guarda; editor guarda tracking; confirmar constructor exige approver', async () => {
    const [viewerProp, editorProp, approverProp] = [`http-v-${uid()}`, `http-e-${uid()}`, `http-a-${uid()}`];
    await insertProperty(viewerProp, { role: 'viewer' });
    await insertProperty(editorProp, { role: 'editor', baseUrl: `https://${uid()}.com` });
    await insertProperty(approverProp, { role: 'approver', baseUrl: `https://${uid()}.com` });
    const app = buildServer();
    const put = (alias: string, payload: Record<string, unknown>) =>
      app.inject({
        method: 'PUT',
        url: `/api/properties/${alias}/container-role`,
        headers: { cookie: AUTH_HEADERS.cookie, 'content-type': 'application/json' },
        payload,
      });

    expect((await app.inject({ method: 'GET', url: `/api/properties/${viewerProp}/container-role`, headers: AUTH_HEADERS })).json()).toMatchObject({ roles: [], confirmed: false });
    expect((await put(viewerProp, { roles: ['tracking'] })).statusCode).toBe(401);
    expect((await put(editorProp, { roles: ['tracking'] })).statusCode).toBe(200);
    expect((await put(editorProp, { roles: ['builder'] })).statusCode).toBe(401);
    expect(installAndPublishTrackingSdk).not.toHaveBeenCalled();

    const response = await put(approverProp, { roles: ['builder'], scope: { type: 'domain' } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ roles: ['builder'], confirmed: true });
    await vi.waitFor(() => expect(installAndPublishTrackingSdk).toHaveBeenCalledWith(approverProp, expect.anything(), SESSION_EMAIL));
  });

  it('el paso de alta guarda los estilos antes de decidir el SDK: un constructor solo nativo no lo recibe', async () => {
    const [nativeProp, hybridProp] = [`http-n-${uid()}`, `http-h-${uid()}`];
    await insertProperty(nativeProp, { role: 'editor', baseUrl: `https://${uid()}.com` });
    await insertProperty(hybridProp, { role: 'approver', baseUrl: `https://${uid()}.com` });
    const app = buildServer();
    const put = (alias: string, payload: Record<string, unknown>) =>
      app.inject({
        method: 'PUT',
        url: `/api/properties/${alias}/container-role`,
        headers: { cookie: AUTH_HEADERS.cookie, 'content-type': 'application/json' },
        payload,
      });
    vi.mocked(installAndPublishTrackingSdk).mockClear();

    expect((await put(nativeProp, { roles: ['builder'], taggingStyles: [] })).statusCode).toBe(400);
    // Constructor solo nativo: no instala nada, así que alcanza con editor.
    const nativeResponse = await put(nativeProp, { roles: ['builder'], taggingStyles: ['native'] });
    expect(nativeResponse.statusCode).toBe(200);
    const [nativeRow] = await db.select({ styles: gtmProperties.taggingStyles }).from(gtmProperties).where(eq(gtmProperties.alias, nativeProp));
    expect(nativeRow!.styles).toEqual(['native']);

    expect((await put(hybridProp, { roles: ['builder'], taggingStyles: ['native', 'sdk'] })).statusCode).toBe(200);
    await vi.waitFor(() => expect(installAndPublishTrackingSdk).toHaveBeenCalledWith(hybridProp, expect.anything(), SESSION_EMAIL));
    expect(installAndPublishTrackingSdk).not.toHaveBeenCalledWith(nativeProp, expect.anything(), expect.anything());
    // Ganar después el estilo sdk lleva al SDK: exige approver.
    expect((await put(nativeProp, { roles: ['builder'], taggingStyles: ['sdk'] })).statusCode).toBe(401);
  });

  it('un conflicto se informa con 400 y no se guarda', async () => {
    const host = `${uid()}.com`;
    const [a, b] = [`http-c1-${uid()}`, `http-c2-${uid()}`];
    await insertProperty(a, { baseUrl: `https://${host}` });
    await insertProperty(b, { baseUrl: `https://${host}` });
    await setContainerRole(a, { roles: ['builder'] }, SESSION_EMAIL);
    const app = buildServer();

    const response = await app.inject({
      method: 'PUT',
      url: `/api/properties/${b}/container-role`,
      headers: { cookie: AUTH_HEADERS.cookie, 'content-type': 'application/json' },
      payload: { roles: ['builder'], scope: { type: 'domain' } },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().message ?? response.json().error).toMatch(/constructores de todo/);
    expect((await getContainerRole(b)).confirmed).toBe(false);
  });

  it('detección: editor+ y sin dominio pide la dirección', async () => {
    const alias = `http-d-${uid()}`;
    await insertProperty(alias, { role: 'viewer' });
    const app = buildServer();
    const response = await app.inject({ method: 'POST', url: `/api/properties/${alias}/container-detection`, headers: AUTH_HEADERS });
    expect(response.statusCode).toBe(401);
  });
});

describe('alcance por subdominio', () => {
  it('rutas > subdominio > dominio, con *.sitio.com como patrón', () => {
    const records = [
      record('dominio', ['builder']),
      record('tienda', ['builder'], { type: 'subdomain', host: 'shop.sitio.com' }),
      record('pago', ['builder'], { type: 'routes', host: 'shop.sitio.com', routes: ['/pago'] }),
    ];
    expect(resolveBuilderForUrl(records, 'https://shop.sitio.com/pago')).toBe('pago');
    expect(resolveBuilderForUrl(records, 'https://shop.sitio.com/')).toBe('tienda');
    expect(resolveBuilderForUrl(records, 'https://blog.sitio.com/')).toBe('dominio');
    const wildcard = { type: 'subdomain' as const, host: '*.sitio.com', routes: [] };
    expect(isUrlInScope(wildcard, 'https://blog.sitio.com/')).toBe(true);
    expect(isUrlInScope(wildcard, 'https://sitio.com/')).toBe(false);
  });

  it('dos constructores del mismo subdominio (o un comodín que lo cubre) chocan', () => {
    expect(findBuilderConflicts([record('a', ['builder'], { type: 'subdomain', host: '*.sitio.com' }), record('b', ['builder'], { type: 'subdomain', host: 'shop.sitio.com' })])).toHaveLength(1);
    expect(findBuilderConflicts([record('a', ['builder'], { type: 'subdomain', host: 'blog.sitio.com' }), record('b', ['builder'], { type: 'subdomain', host: 'shop.sitio.com' })])).toEqual([]);
  });

  it('scopesIntersect cruza tipos: el dominio cubre sus subdominios y sus rutas', () => {
    const domain = { type: 'domain' as const, host: 'sitio.com', routes: [] };
    expect(scopesIntersect(domain, { type: 'routes', host: 'shop.sitio.com', routes: ['/pago'] })).toBe(true);
    expect(scopesIntersect({ type: 'subdomain', host: '*.sitio.com', routes: [] }, { type: 'routes', host: 'sitio.com', routes: ['/'] })).toBe(false);
    expect(scopesIntersect({ type: 'routes', host: 'sitio.com', routes: ['/a'] }, { type: 'routes', host: 'sitio.com', routes: ['/b'] })).toBe(false);
  });
});

describe('alcance de las conexiones de plataformas', () => {
  it('guarda el alcance propio, elige destinos por URL y solo avisa del MISMO ID desde dos contenedores', async () => {
    const orgHost = `${uid()}.com`;
    const [tracking1, tracking2] = [`plat-t1-${uid()}`, `plat-t2-${uid()}`];
    await insertProperty(tracking1, { baseUrl: `https://${orgHost}` });
    await insertProperty(tracking2, { baseUrl: `https://${orgHost}` });

    // Dos GA4 distintos en el mismo contenedor: normal, sin aviso.
    await grantPlatformConsent({ propertyAlias: tracking1, platform: 'ga4', platformId: 'G-TIENDA', userId: SESSION_USER_ID });
    const checkout = await grantPlatformConsent({
      propertyAlias: tracking1,
      platform: 'ga4',
      platformId: 'G-PAGO',
      scope: { type: 'routes', routes: ['/checkout'] },
      userId: SESSION_USER_ID,
    });
    expect(checkout.scope).toEqual({ type: 'routes', host: null, routes: ['/checkout'] });

    const connections = (await listOrganizationPlatformConnections(ORG_ID)).filter((item) => [tracking1, tracking2].includes(item.propertyAlias));
    expect(selectConnectionsForUrl(connections, 'ga4', `https://${orgHost}/checkout`).map((item) => item.platformId).sort()).toEqual(['G-PAGO', 'G-TIENDA']);
    expect(selectConnectionsForUrl(connections, 'ga4', `https://${orgHost}/`).map((item) => item.platformId)).toEqual(['G-TIENDA']);
    expect(findDuplicateDestinations(connections)).toEqual([]);

    // El mismo G-TIENDA desde otro contenedor en el mismo dominio: cuenta doble.
    await grantPlatformConsent({ propertyAlias: tracking2, platform: 'ga4', platformId: 'G-TIENDA', userId: SESSION_USER_ID });
    const again = (await listOrganizationPlatformConnections(ORG_ID)).filter((item) => [tracking1, tracking2].includes(item.propertyAlias));
    const duplicates = findDuplicateDestinations(again);
    expect(duplicates).toHaveLength(1);
    expect(duplicates[0]).toContain('se cuenta dos veces');
  });

  it('la ruta HTTP valida el alcance y devuelve el aviso, sin bloquear', async () => {
    const host = `${uid()}.com`;
    const [a, b] = [`plat-http-a-${uid()}`, `plat-http-b-${uid()}`];
    await insertProperty(a, { baseUrl: `https://${host}`, role: 'editor' });
    await insertProperty(b, { baseUrl: `https://${host}`, role: 'editor' });
    const app = buildServer();
    const post = (alias: string, payload: Record<string, unknown>) =>
      app.inject({
        method: 'POST',
        url: `/api/properties/${alias}/platform-consents`,
        headers: { cookie: AUTH_HEADERS.cookie, 'content-type': 'application/json' },
        payload,
      });

    expect((await post(a, { platform: 'clarity', platformId: 'abc', scope: { type: 'routes', routes: [] } })).statusCode).toBe(400);
    expect((await post(a, { platform: 'clarity', platformId: 'abc', scope: { type: 'subdomain', host: `*.${host}` } })).json().warnings).toEqual([]);
    const second = await post(b, { platform: 'clarity', platformId: 'abc', scope: { type: 'domain' } });
    expect(second.statusCode).toBe(200);
    expect(second.json().warnings[0]).toContain('abc recibe eventos desde');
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
    const { aliases: [a] } = await pair('solo-b');
    const saved = await setContainerRole(a!, { roles: ['builder'] }, SESSION_EMAIL);
    expect(saved).toMatchObject({ roles: ['builder'], receivesFrom: [] });
    expect(needsTrackingSdk(saved, SDK_STYLES)).toBe(true);
  });

  it('solo tracking: no lleva el SDK; no puede recibir de sí misma', async () => {
    const { aliases: [a] } = await pair('solo-t');
    await expect(setContainerRole(a!, { roles: ['tracking'], receivesFrom: [a!] }, SESSION_EMAIL)).rejects.toThrow(/también tiene que tener el rol constructor/);
    const saved = await setContainerRole(a!, { roles: ['tracking'] }, SESSION_EMAIL);
    expect(needsTrackingSdk(saved, SDK_STYLES)).toBe(false);
  });

  it('constructor y tracking en el mismo contenedor: recibe de sí misma y lleva el SDK', async () => {
    const { aliases: [a] } = await pair('ambos');
    const saved = await setContainerRole(a!, { roles: ['tracking', 'builder'], receivesFrom: [a!] }, SESSION_EMAIL);
    expect(saved).toMatchObject({ roles: ['builder', 'tracking'], receivesFrom: [a] });
    expect(needsTrackingSdk(saved, SDK_STYLES)).toBe(true);
    expect(trackersOf([saved], a!)).toEqual([a]);
  });

  it('constructor → tracking en dos contenedores, y varios tracking de un mismo constructor', async () => {
    const { aliases: [builder, t1, t2] } = await pair('varios');
    await setContainerRole(builder!, { roles: ['builder'] }, SESSION_EMAIL);
    await setContainerRole(t1!, { roles: ['tracking'], receivesFrom: [builder!] }, SESSION_EMAIL);
    await setContainerRole(t2!, { roles: ['tracking'], receivesFrom: [builder!] }, SESSION_EMAIL);
    const records = await Promise.all([builder!, t1!, t2!].map(getContainerRole));
    expect(trackersOf(records, builder!).sort()).toEqual([t1, t2].sort());
  });

  it('la regla de un constructor por ruta aplica aunque el otro también sea tracking', async () => {
    const { aliases: [a, b] } = await pair('choque');
    await setContainerRole(a!, { roles: ['builder', 'tracking'], receivesFrom: [a!] }, SESSION_EMAIL);
    await expect(setContainerRole(b!, { roles: ['builder'] }, SESSION_EMAIL)).rejects.toThrow(/constructores de todo/);
    // Un segundo contenedor solo de tracking en el mismo dominio no choca.
    expect((await setContainerRole(b!, { roles: ['tracking'], receivesFrom: [a!] }, SESSION_EMAIL)).roles).toEqual(['tracking']);
  });

  it('confirmado sin roles = no gestionado: el SDK no aplica', async () => {
    const { aliases: [a] } = await pair('ninguno');
    const saved = await setContainerRole(a!, { roles: [] }, SESSION_EMAIL);
    expect(saved).toMatchObject({ roles: [], confirmed: true });
    expect(needsTrackingSdk(saved, SDK_STYLES)).toBe(false);
  });

  it('cambiar roles que no tocan al constructor no exige approver; ganar o perder constructor sí', () => {
    const current = record('x', ['tracking']);
    expect(roleChangeAffectsSdk(current, { roles: ['tracking'] })).toBe(false);
    expect(roleChangeAffectsSdk(current, { roles: ['tracking', 'builder'] })).toBe(true);
    expect(roleChangeAffectsSdk(record('x', ['builder', 'tracking']), { roles: ['builder'] })).toBe(false);
    expect(roleChangeAffectsSdk(record('x', ['builder']), { roles: ['builder'], scope: { type: 'routes', routes: ['/a'] } })).toBe(true);
    expect(roleChangeAffectsSdk(record('x', ['builder']), { roles: null })).toBe(true);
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

  it('un constructor que gana o pierde el estilo sdk exige approver', () => {
    const builder = record('x', ['builder']);
    expect(roleChangeAffectsSdk(builder, { roles: ['builder'] }, { before: ['sdk'], after: ['native'] })).toBe(true);
    expect(roleChangeAffectsSdk(builder, { roles: ['builder'] }, { before: ['native'], after: ['sdk', 'native'] })).toBe(true);
    expect(roleChangeAffectsSdk(builder, { roles: ['builder'] }, { before: ['sdk'], after: ['sdk', 'native'] })).toBe(false);
    // Confirmar un constructor solo nativo no instala nada: no exige approver.
    expect(roleChangeAffectsSdk(record('x', null), { roles: ['builder'] }, { before: ['sdk'], after: ['native'] })).toBe(false);
  });
});
