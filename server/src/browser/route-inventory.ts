/**
 * Inventario de rutas de una propiedad registrada: qué hay en cada una, qué pide al servidor y
 * qué no se revisó. Recorre por partes y guarda el avance en este equipo para continuar.
 */
import type { Browser } from 'playwright';
import {
  getContainerRole,
  isUrlInScope,
  listContainerRoles,
  normalizeHost,
  type ContainerScope,
} from '../gtm/container-roles.js';
import { getProperty } from '../gtm/property-registry.js';
import { dataPath } from '../lib/data-dir.js';
import { AppError } from '../lib/errors.js';
import type { Operation } from '../lib/operation.js';
import { assertPublicHttpUrl } from '../lib/ssrf-guard.js';
import { readTextIfExists, writeTextAtomic } from '../store/atomic-file.js';
import { templatePath } from './endpoint-shape.js';
import { groupRoutes, type CommonParts, type RouteGroup } from './route-groups.js';
import { installLiveTrafficGuard } from './live-traffic-guard.js';
import { gotoPublicUrl, newGuardedContext } from './navigation-guard.js';
import type { ConsentChoice, Viewport } from './page-conditions.js';
import {
  createExplorer,
  MAX_ELEMENTS,
  type Explorer,
  type FoundElement,
  type NotPressed,
  type RouteVisit,
} from './route-explorer.js';
import { readSourceRoutes, type SourceRoutes } from './route-sources.js';
import { closeBrowser, defaultLauncher, openBrowser, pendingBrowsers, type BrowserLauncher } from './sessions.js';
import type { GtmPropertyRecord } from '../gtm/gtm-client.js';

export const MAX_ROUTES = 150;
const MAX_OVER_LIMIT = 1_000;
const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 25;
/** Bajo el tope de texto de un resultado (`mcp/tool.ts`), con margen para lo que añade al limpiarlo. */
const MAX_RESULT = 55_000;
/** De una misma plantilla, cuántas se miran a fondo; las demás solo se comparan. */
const FULL_SAMPLES = 2;
const NOT_A_PAGE = /\.(pdf|jpe?g|png|gif|webp|svg|zip|docx?|xlsx?|pptx?|mp[34]|webm|css|js|json|xml|txt|ico|woff2?)$/i;

export interface InventoryElement extends FoundElement {
  viewports: Viewport[];
  consent: ConsentChoice[];
}

export interface InventoryRoute {
  path: string;
  template: string;
  viewports: Viewport[];
  consent: ConsentChoice[];
  elements: InventoryElement[];
  endpoints: RouteVisit['endpoints'];
  notPressed: NotPressed[];
  dataLayerEvents: string[];
  storageKeys: string[];
}

export interface Inventory {
  groups: RouteGroup[];
  /** Lo que está en casi todas las rutas de esta parte: no se repite en cada entrada. */
  common: CommonParts;
  skipped: Array<{ path: string; reason: string }>;
  needsSession: string[];
  /** Rutas conocidas hasta ahora, revisadas o no. */
  total: number;
  nextOffset: number | null;
  notReviewed: string[];
  /** Cuándo empezó este recorrido. Falta en los guardados antes de anotarla. */
  inventoriedAt?: string;
}

interface Done {
  route: InventoryRoute;
  structure: string;
  texts: string;
  parent: string;
}

interface State {
  key: string;
  pending: string[];
  known: string[];
  done: Done[];
  skipped: Inventory['skipped'];
  needsSession: string[];
  notReviewed: string[];
  /** Rutas encontradas que no entraron por el tope. */
  overLimit?: string[];
  startedAt?: string;
}

export interface InventoryInput {
  routes?: string[];
  offset?: number;
  limit?: number;
  restart?: boolean;
}

export interface InventoryOptions extends Operation {
  launchBrowser?: BrowserLauncher;
  sources?: (property: GtmPropertyRecord) => Promise<SourceRoutes>;
}

/** El alcance de la propiedad y, si construye, sin lo que otro constructor cubre con más precisión. */
async function scopeChecker(property: GtmPropertyRecord, host: string): Promise<(url: string) => string | null> {
  const own = await getContainerRole(property.alias);
  const scope: ContainerScope = own.scope.host ? own.scope : { ...own.scope, host };
  const rank = (item: ContainerScope) => (item.type === 'routes' ? 2 : item.type === 'subdomain' ? 1 : 0);
  const others = own.roles.includes('builder')
    ? (await listContainerRoles(property.client)).filter(
        (other) =>
          other.propertyAlias !== own.propertyAlias &&
          other.roles.includes('builder') &&
          rank(other.scope) > rank(scope)
      )
    : [];
  return (url) => {
    if (!isUrlInScope(scope, url)) return 'fuera del alcance de la propiedad';
    const owner = others.find((other) => isUrlInScope(other.scope, url));
    return owner ? `la construye la propiedad "${owner.propertyAlias}"` : null;
  };
}

async function sitemapUrls(browser: Browser, origin: string): Promise<string[]> {
  const context = await newGuardedContext(browser);
  try {
    await installLiveTrafficGuard(context, []);
    const page = await context.newPage();
    const read = async (url: string): Promise<string[]> => {
      try {
        // Se lee la respuesta de la propia navegación: así pasa por las mismas guardas que una página.
        const answer = page.waitForResponse(
          (response) => response.request().isNavigationRequest() && response.url() === new URL(url).href,
          { timeout: 10_000 }
        );
        const [response] = await Promise.all([answer, gotoPublicUrl(page, url)]);
        const text = response.ok() ? await response.text() : '';
        return [...text.slice(0, 2_000_000).matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((match) =>
          match[1]!.replace(/&amp;/g, '&')
        );
      } catch {
        return [];
      }
    };
    const found = await read(`${origin}/sitemap.xml`);
    const nested = found.filter((url) => /\.xml$/i.test(url) && URL.parse(url)?.origin === origin).slice(0, 3);
    for (const url of nested) found.push(...(await read(url)));
    return found.filter((url) => !/\.xml$/i.test(url)).slice(0, 500);
  } finally {
    await context.close().catch(() => {});
  }
}

const parentOf = (path: string) => `${path.slice(0, path.lastIndexOf('/'))}/`;

export async function inventoryRoutes(
  propertyAlias: string,
  input: InventoryInput = {},
  options: InventoryOptions = {}
): Promise<Inventory> {
  const { signal, progress, launchBrowser = defaultLauncher, sources = readSourceRoutes } = options;
  const property = await getProperty(propertyAlias);
  if (!property.baseUrl)
    throw new AppError(
      'CONFIG_ERROR',
      `"${propertyAlias}" no tiene una dirección registrada. Complétala con gtm_update_property.`
    );
  await assertPublicHttpUrl(property.baseUrl);
  const base = new URL(property.baseUrl);
  const outOfScope = await scopeChecker(property, normalizeHost(base.hostname)!);
  const offset = Math.max(0, input.offset ?? 0);
  const limit = Math.min(MAX_LIMIT, Math.max(1, input.limit ?? DEFAULT_LIMIT));
  const file = dataPath('inventory', `${property.alias.replace(/[^\w.-]/g, '_')}.json`);
  const key = JSON.stringify([property.baseUrl, input.routes ?? null]);
  let state: State | null = null;
  if (!input.restart) {
    try {
      const saved = JSON.parse(readTextIfExists(file) ?? 'null') as State | null;
      state = saved?.key === key ? saved : null;
    } catch {
      // Un avance ilegible se rehace.
    }
  }

  /** Agrega una ruta a la cola: del mismo sitio, sin parámetros y dentro del alcance. */
  const enqueue = (target: State, value: string, explicit = false) => {
    const url = URL.parse(value, base);
    const skip = (reason: string) => {
      if (explicit) target.skipped.push({ path: value.slice(0, 200), reason });
    };
    if (!url || !/^https?:$/.test(url.protocol)) return skip('no es una dirección de una página');
    if (normalizeHost(url.hostname) !== normalizeHost(base.hostname)) return skip('es de otro sitio');
    const path = url.pathname.replace(/(.)\/+$/, '$1');
    const reason = outOfScope(`${base.origin}${path}`);
    if (reason) return skip(reason);
    if (NOT_A_PAGE.test(path) || target.known.includes(path)) return;
    if (target.known.length >= MAX_ROUTES) {
      const over = (target.overLimit ??= []);
      if (!explicit && over.length < MAX_OVER_LIMIT && !over.includes(path)) over.push(path);
      return skip(`se llegó al tope de ${MAX_ROUTES} rutas`);
    }
    target.known.push(path);
    target.pending.push(path);
  };

  const wanted = offset + limit;
  if (!state || (state.pending.length > 0 && state.done.length < wanted)) {
    const browser = await openBrowser(launchBrowser);
    const explorers = new Map<string, Explorer>();
    try {
      signal?.throwIfAborted();
      if (!state) {
        state = {
          key,
          pending: [],
          known: [],
          done: [],
          skipped: [],
          needsSession: [],
          notReviewed: [],
          startedAt: new Date().toISOString(),
        };
        if (input.routes?.length) {
          for (const route of input.routes) enqueue(state, route, true);
        } else {
          enqueue(state, base.pathname, true);
          const read = await sources(property);
          state.notReviewed.push(...read.notReviewed);
          for (const path of [...read.paths, ...(await sitemapUrls(browser, base.origin))]) enqueue(state, path);
        }
      }
      const explorerOf = async (viewport: Viewport, consent: ConsentChoice) => {
        const name = `${viewport} ${consent}`;
        if (!explorers.has(name)) explorers.set(name, await createExplorer(browser, viewport, consent));
        return explorers.get(name)!;
      };
      while (state.pending.length > 0 && state.done.length < wanted) {
        signal?.throwIfAborted();
        // Un recorrido largo sigue en uso: sin esto lo cerraría la limpieza por tiempo.
        pendingBrowsers.set(browser, Date.now());
        const path = state.pending.shift()!;
        const shown = templatePath(path);
        progress?.(state.done.length, state.known.length, `Revisando ${shown}`);
        const url = `${base.origin}${path}`;
        const first = await (await explorerOf('desktop', 'accept')).visit(url, (end) => outOfScope(end) === null);
        if ('skipped' in first) {
          if (first.needsSession) state.needsSession.push(shown);
          else state.skipped.push({ path: shown, reason: first.skipped });
          continue;
        }
        // Lo que redirige a una ruta ya conocida no se repite.
        if (first.endPath !== path && state.known.includes(first.endPath)) {
          state.skipped.push({ path: shown, reason: `redirige a ${templatePath(first.endPath)}` });
          continue;
        }
        const texts = JSON.stringify([first.headings, first.elements.map((element) => element.label)]);
        const parent = parentOf(path);
        const siblings = state.done.filter(
          (item) => item.parent === parent && item.parent !== '/' && item.structure === first.structure
        );
        const twin = state.done.some(
          (item) => item.structure === first.structure && item.texts === texts && item.parent === parent
        );
        const template = siblings.length > 0 ? `${templatePath(parent)}:id` : shown;
        for (const item of siblings) item.route.template = template;

        const visits: Array<{ viewport: Viewport; consent: ConsentChoice; visit: RouteVisit }> = [
          { viewport: 'desktop', consent: 'accept', visit: first },
        ];
        if (siblings.length < FULL_SAMPLES || !twin) {
          const combos: Array<[Viewport, ConsentChoice]> = [
            ['mobile', 'accept'],
            ...(first.banner
              ? ([
                  ['desktop', 'reject'],
                  ['mobile', 'reject'],
                ] as Array<[Viewport, ConsentChoice]>)
              : []),
          ];
          signal?.throwIfAborted();
          // Cada combinación tiene su propio contexto: se miran a la vez.
          const others = await Promise.all(
            combos.map(async ([viewport, consent]) => ({
              viewport,
              consent,
              visit: await (await explorerOf(viewport, consent)).visit(url, (end) => outOfScope(end) === null),
            }))
          );
          for (const { viewport, consent, visit } of others) {
            if ('skipped' in visit)
              state.notReviewed.push(
                `${shown} en ${viewport} ${consent === 'reject' ? 'rechazando' : 'aceptando'} cookies: ${visit.skipped}.`
              );
            else visits.push({ viewport, consent, visit });
          }
        }
        const elements = new Map<string, InventoryElement>();
        const endpoints = new Map<string, RouteVisit['endpoints'][number]>();
        const notPressed = new Map<string, NotPressed>();
        for (const { viewport, consent, visit } of visits) {
          for (const element of visit.elements) {
            const id = `${element.kind}|${element.label}|${element.action ?? ''}`;
            const known = elements.get(id) ?? { ...element, viewports: [], consent: [] };
            if (!known.viewports.includes(viewport)) known.viewports.push(viewport);
            if (!known.consent.includes(consent)) known.consent.push(consent);
            if (elements.size < MAX_ELEMENTS * 2) elements.set(id, known);
          }
          for (const endpoint of visit.endpoints) endpoints.set(JSON.stringify({ ...endpoint, count: 0 }), endpoint);
          for (const item of visit.notPressed) notPressed.set(`${item.label}|${item.reason}`, item);
          for (const link of visit.links) if (!input.routes?.length) enqueue(state, link);
        }
        state.done.push({
          structure: first.structure,
          texts,
          parent,
          route: {
            path: shown,
            template,
            viewports: [...new Set(visits.map((item) => item.viewport))],
            consent: [...new Set(visits.map((item) => item.consent))],
            elements: [...elements.values()],
            endpoints: [...endpoints.values()].slice(0, 40),
            notPressed: [...notPressed.values()],
            dataLayerEvents: [...new Set(visits.flatMap((item) => item.visit.dataLayerEvents))],
            storageKeys: [...new Set(visits.flatMap((item) => item.visit.storageKeys))],
          },
        });
        writeTextAtomic(file, JSON.stringify(state));
      }
    } finally {
      await Promise.all([...explorers.values()].map((explorer) => explorer.close()));
      pendingBrowsers.delete(browser);
      await closeBrowser(browser);
    }
    writeTextAtomic(file, JSON.stringify(state));
  }

  const { done, pending, skipped, needsSession, overLimit = [], startedAt } = state;
  const omitted = overLimit.length >= MAX_OVER_LIMIT ? `más de ${MAX_OVER_LIMIT}` : String(overLimit.length);
  const notReviewed =
    overLimit.length > 0
      ? [
          ...state.notReviewed,
          `Quedaron fuera ${omitted} rutas por el tope de ${MAX_ROUTES}. Para revisar alguna, pídela por su ruta.`,
        ]
      : state.notReviewed;
  const report = (end: number): Inventory => ({
    ...groupRoutes(done.slice(offset, end)),
    skipped,
    needsSession,
    total: done.length + pending.length,
    nextOffset: done.length > end || pending.length > 0 ? end : null,
    notReviewed,
    ...(startedAt ? { inventoriedAt: startedAt } : {}),
  });
  // Si aun agrupado no cabe, se entregan menos rutas y la siguiente llamada sigue desde ahí.
  let end = Math.min(wanted, done.length);
  let result = report(end);
  while (end > offset + 1 && JSON.stringify(result).length > MAX_RESULT) result = report((end -= 1));
  return result;
}
