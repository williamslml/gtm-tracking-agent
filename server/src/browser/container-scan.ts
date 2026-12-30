/**
 * Qué contenedores de GTM cargan en cada página del sitio (detección de
 * roles, ver gtm/container-detection.ts). Solo mira: abre cada URL con la
 * misma infraestructura del QA (contexto con la guarda de navegación y SSRF,
 * `gotoPublicUrl`) y anota los `GTM-XXXX` que aparecen en las peticiones a
 * `googletagmanager.com/gtm.js?id=` y en `window.google_tag_manager`, más los
 * IDs de plataformas que reciben hits en esa página (G-XXXX, píxel de Meta,
 * proyecto de Clarity...) con los mismos analizadores del QA
 * (`tracking/registry.ts`). Nunca hace clic, nunca escribe y nunca toca GTM.
 */
import type { Page } from 'playwright';
import { closeBrowser, defaultLauncher, openBrowser, pendingBrowsers, type BrowserLauncher } from './sessions.js';
import { pageError } from './external-block.js';
import { hasStopped, PAGE_STOPPED } from './responsiveness.js';
import { gotoPublicUrl, newGuardedContext } from './navigation-guard.js';
import { installLiveTrafficGuard } from './live-traffic-guard.js';
import { assertPublicHttpUrl } from '../lib/ssrf-guard.js';
import type { Operation } from '../lib/operation.js';
import { analyzeTrackingRequests } from '../tracking/registry.js';
import type { TrackingRequest } from '../tracking/types.js';

export interface ContainerScanPage {
  url: string;
  path: string;
  containerIds: string[];
  /** IDs de plataformas que recibieron hits en la página (`platform` con los ids del catálogo de destinos). */
  platforms: Array<{ platform: string; id: string }>;
  /** Si la página no se pudo abrir: el motivo, sin datos sensibles. */
  error?: string;
}

const GTM_ID = /^GTM-[A-Z0-9]+$/;
const MAX_PAGES = 6;

/** `GTM-XXXX` de una URL de `gtm.js`, o `null` si no es una. */
export function gtmIdFromRequestUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (!/(^|\.)googletagmanager\.com$/.test(url.hostname) || !url.pathname.endsWith('/gtm.js')) return null;
    const id = url.searchParams.get('id')?.toUpperCase() ?? '';
    return GTM_ID.test(id) ? id : null;
  } catch {
    return null;
  }
}

/** El analizador del QA usa `bing_uet`; el catálogo de destinos, `bing`. */
const DESTINATION_ID: Record<string, string> = { bing_uet: 'bing' };

/** IDs de plataformas de los hits, sin repetir. */
export function platformIdsFromRequests(
  requests: TrackingRequest[],
  firstPartyHost: string | null
): Array<{ platform: string; id: string }> {
  const seen = new Map<string, { platform: string; id: string }>();
  for (const hit of analyzeTrackingRequests(requests, { firstPartyHost }).hits) {
    if (!hit.accountId) continue;
    const platform = DESTINATION_ID[hit.platform] ?? hit.platform;
    seen.set(`${platform}:${hit.accountId}`, { platform, id: hit.accountId });
  }
  return [...seen.values()].sort((a, b) => `${a.platform}${a.id}`.localeCompare(`${b.platform}${b.id}`));
}

async function scanPage(
  page: Page,
  url: string
): Promise<{ ids: Set<string>; links: string[]; platforms: Array<{ platform: string; id: string }> }> {
  const ids = new Set<string>();
  const requests: TrackingRequest[] = [];
  page.on('request', (request) => {
    const id = gtmIdFromRequestUrl(request.url());
    if (id) ids.add(id);
    requests.push({
      url: request.url(),
      method: request.method?.() ?? 'GET',
      body: request.postData?.() ?? undefined,
      resourceType: request.resourceType?.(),
    });
  });
  await gotoPublicUrl(page, url);
  await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => undefined);
  const fromWindow = (await page
    .evaluate(() =>
      Object.keys((window as unknown as { google_tag_manager?: Record<string, unknown> }).google_tag_manager ?? {})
    )
    .catch(() => [])) as string[];
  for (const key of fromWindow ?? []) if (GTM_ID.test(key)) ids.add(key);
  const links = (await page
    .evaluate(() =>
      Array.from(document.querySelectorAll('a[href]')).map((anchor) => (anchor as HTMLAnchorElement).href)
    )
    .catch(() => [])) as string[];
  if (hasStopped(page)) throw new Error(PAGE_STOPPED);
  return { ids, links: links ?? [], platforms: platformIdsFromRequests(requests, new URL(url).hostname) };
}

/** Rutas del mismo origen enlazadas desde la portada, sin repetir ni anclas. */
export function pickLinkedRoutes(base: string, links: string[], limit: number): string[] {
  const origin = new URL(base).origin;
  const seen = new Set<string>([new URL(base).pathname.replace(/\/+$/, '') || '/']);
  const picked: string[] = [];
  for (const link of links) {
    let url: URL;
    try {
      url = new URL(link, base);
    } catch {
      continue;
    }
    if (url.origin !== origin) continue;
    const path = url.pathname.replace(/\/+$/, '') || '/';
    if (seen.has(path)) continue;
    seen.add(path);
    picked.push(`${origin}${path}`);
    if (picked.length >= limit) break;
  }
  return picked;
}

/**
 * Abre cada URL (y, con `discoverLinks`, hasta esa cantidad de rutas
 * enlazadas desde la primera) y devuelve los contenedores de cada una.
 */
export async function scanGtmContainers(
  urls: string[],
  options: { discoverLinks?: number; launchBrowser?: BrowserLauncher; operation?: Operation } = {}
): Promise<ContainerScanPage[]> {
  const { signal, progress } = options.operation ?? {};
  const queue = [...new Set(urls)].slice(0, MAX_PAGES);
  for (const url of queue) await assertPublicHttpUrl(url);

  const browser = await openBrowser(options.launchBrowser ?? defaultLauncher);
  const results: ContainerScanPage[] = [];
  try {
    // Si se canceló mientras abría, nadie lo cerró todavía.
    signal?.throwIfAborted();
    const context = await newGuardedContext(browser);
    await installLiveTrafficGuard(context, []);
    for (let index = 0; index < queue.length && index < MAX_PAGES; index++) {
      const url = queue[index]!;
      signal?.throwIfAborted();
      progress?.(index, queue.length, `Revisando ${new URL(url).pathname}`);
      const page = await context.newPage();
      try {
        const { ids, links, platforms } = await scanPage(page, url);
        results.push({ url, path: new URL(url).pathname || '/', containerIds: [...ids].sort(), platforms });
        if (index === 0 && options.discoverLinks) {
          const room = Math.min(options.discoverLinks, MAX_PAGES - queue.length);
          for (const extra of pickLinkedRoutes(url, links, room)) if (!queue.includes(extra)) queue.push(extra);
        }
      } catch (raw) {
        signal?.throwIfAborted();
        const error = pageError(raw, page);
        results.push({
          url,
          path: new URL(url).pathname || '/',
          containerIds: [],
          platforms: [],
          error: error instanceof Error ? error.message.split('\n')[0] : 'No se pudo abrir la página',
        });
      } finally {
        await page.close().catch(() => undefined);
      }
    }
  } finally {
    pendingBrowsers.delete(browser);
    await closeBrowser(browser);
  }
  return results;
}
