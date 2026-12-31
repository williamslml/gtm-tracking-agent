/**
 * Búsqueda de elementos en la página real para configurar un evento.
 */
import { randomUUID } from 'node:crypto';
import type { Page } from 'playwright';
import { COLLECT_ELEMENTS, describeElementsSource, type CollectedPage } from './element-collector.js';
import { findPatternMatches, matchElementsByDescription, positionOf } from './element-finder.js';
import { getFinderInjectionSource } from './finder-injection.js';
import type { ElementCandidate, ElementDescription, NetworkCall, PatternMatch } from './types.js';
import { childLogger } from '../lib/logger.js';
import { assertPublicHttpUrl } from '../lib/ssrf-guard.js';
import { gotoPublicUrl, newGuardedContext } from './navigation-guard.js';
import { installLiveTrafficGuard } from './live-traffic-guard.js';
import { looksLikeBlockPage, pageError, looksLikeExternalBlock } from './external-block.js';
import {
  releaseSession,
  sessions,
  pendingBrowsers,
  evictStaleSessions,
  ensureEvictionTimerStarted,
  openBrowser,
  type BrowserLauncher,
  defaultLauncher,
} from './sessions.js';

const log = childLogger('browser.runner');

export interface FindElementResult {
  sessionId: string;
  exactMatch: ElementCandidate | null;
  similarMatches: ElementCandidate[];
  patternMatches: PatternMatch[];
  /**
   * Presente cuando `page.goto`/la búsqueda de candidatos falló de un modo
   * que pinta bloqueo externo (`looksLikeExternalBlock`, `external-block.ts`)
   * Con esto presente, `exactMatch`/`similarMatches`/`patternMatches` quedan vacíos:
   * nunca hay que confiar en ellos si `blocked` está seteado.
   */
  blocked?: { reason: string };
}

const BLOCKED_REASON = 'Puede haber un bloqueo externo, como un CAPTCHA o una detección de bots.';

const SETTLE_INTERVAL_MS = 500;
const SETTLE_MAX_ROUNDS = 14;

/**
 * Lee la página cuando deja de cambiar. Una aplicación web carga vacía y dibuja después; leerla antes haría
 * decir que el elemento no existe. Una navegación propia del sitio corta una lectura: se repite.
 */
async function collectWhenSettled(page: Page): Promise<CollectedPage> {
  let last: CollectedPage | undefined;
  let stable = 0;
  let failure: unknown;
  for (let round = 0; round < SETTLE_MAX_ROUNDS && stable < 2; round += 1) {
    if (round > 0) await page.waitForTimeout(SETTLE_INTERVAL_MS);
    try {
      const current = (await page.evaluate(COLLECT_ELEMENTS)) as CollectedPage;
      stable = last && current.elements.length > 0 && current.elements.length === last.elements.length ? stable + 1 : 0;
      last = current;
    } catch (error) {
      if (!(error instanceof Error) || !/context was destroyed|navigation|Cannot find context/i.test(error.message))
        throw error;
      failure = error;
      stable = 0;
    }
  }
  if (!last) throw failure;
  return last;
}

const DISCOVERY_SCREENSHOT_MARGIN_PX = 120;

const DISCOVERY_HIGHLIGHT_ATTR = 'data-gtm-agent-discovery-highlight';

/**
 * Vista amplia (no la página completa, no un recorte exacto) del elemento
 * recién encontrado, con un resaltado — mismo criterio visual que pidió el
 * usuario (ver plan). Nunca rompe `findElement`: cualquier falla al
 * capturar es silenciosa, la evidencia es un plus, no un requisito de la
 * búsqueda.
 */
async function captureDiscoveryScreenshot(page: Page, selector: string): Promise<string | undefined> {
  try {
    const locator = page.locator(selector).first();
    await locator.scrollIntoViewIfNeeded({ timeout: 2_000 });
    const box = await locator.boundingBox();
    if (!box) return undefined;

    await locator.evaluate((el, attr) => el.setAttribute(attr, 'true'), DISCOVERY_HIGHLIGHT_ATTR);
    await page.addStyleTag({
      content: `[${DISCOVERY_HIGHLIGHT_ATTR}]{outline:3px solid #d33a3c !important;outline-offset:2px !important;}`,
    });

    const viewport = page.viewportSize() ?? { width: 1280, height: 720 };
    const clip = {
      x: Math.max(0, box.x - DISCOVERY_SCREENSHOT_MARGIN_PX),
      y: Math.max(0, box.y - DISCOVERY_SCREENSHOT_MARGIN_PX),
      width: Math.min(viewport.width, box.width + DISCOVERY_SCREENSHOT_MARGIN_PX * 2),
      height: Math.min(viewport.height, box.height + DISCOVERY_SCREENSHOT_MARGIN_PX * 2),
    };
    const buffer = await page.screenshot({ clip });

    await locator.evaluate((el, attr) => el.removeAttribute(attr), DISCOVERY_HIGHLIGHT_ATTR);

    return buffer.toString('base64');
  } catch {
    return undefined;
  }
}

/**
 * "Trackea el botón de cotizar" (modo "single") o "trackea todos los
 * productos" (modo "pattern") sin que el usuario sepa CSS/IDs — lee los
 * elementos con los que se interactúa (ver element-collector.ts) y deja el matcheo por descripción a `element-finder.ts`, puro y testeable
 * aparte. Registra la sesión en el mismo `sessions` Map que usa el resto del
 * archivo. Ante una ambigüedad, `browser_screenshot(sessionId)` sirve
 * para mostrar la página.
 */
export async function findElement(
  baseUrl: string,
  description: string,
  mode: 'single' | 'pattern' = 'single',
  launchBrowser: BrowserLauncher = defaultLauncher
): Promise<FindElementResult> {
  ensureEvictionTimerStarted();
  evictStaleSessions();

  // El baseUrl lo elige el modelo: se rechaza antes de abrir el navegador.
  await assertPublicHttpUrl(baseUrl);

  const sessionId = randomUUID();
  const browser = await openBrowser(launchBrowser);
  const context = await newGuardedContext(browser);
  const page = await context.newPage();
  const networkCalls: NetworkCall[] = [];
  page.on('request', (request) => {
    networkCalls.push({ url: request.url(), method: request.method(), timestamp: Date.now() });
  });
  await installLiveTrafficGuard(context, networkCalls);
  sessions.set(sessionId, { browser, context, page, networkCalls, lastUsedAt: Date.now(), inUse: true });
  pendingBrowsers.delete(browser);

  // Un bloqueo externo (CAPTCHA, detección de bot) puede lanzar una excepción o resolver `page.goto`
  // contra la página de bloqueo. En los dos casos se informa como bloqueo, para no devolver candidatos de
  // esa página ni decir que el elemento no existe. La sesión ya quedó registrada:
  // `browser_screenshot(sessionId)` sirve para mostrar la página de bloqueo.
  try {
    await gotoPublicUrl(page, baseUrl);
    const { elements, viewport, notice } = await collectWhenSettled(page);
    if (looksLikeBlockPage(notice)) {
      log.warn({ event: 'find_element.blocked', sessionId }, 'browser_find_element llegó a una página de verificación');
      return {
        sessionId,
        exactMatch: null,
        similarMatches: [],
        patternMatches: [],
        blocked: { reason: BLOCKED_REASON },
      };
    }

    if (mode === 'pattern') {
      const patternMatches = findPatternMatches(elements, viewport, description);
      log.info(
        {
          event: 'find_element.result',
          sessionId,
          mode,
          candidateCount: elements.length,
          patternMatchCount: patternMatches.length,
        },
        'browser_find_element (modo pattern) completado'
      );
      return { sessionId, exactMatch: null, similarMatches: [], patternMatches };
    }

    const found = matchElementsByDescription(
      elements.map((element) => ({ ...element, position: positionOf(element, viewport) })),
      description
    );
    const chosen = [...(found.exactMatch ? [found.exactMatch] : []), ...found.similarMatches];
    let described: ElementDescription[] = [];
    if (chosen.length > 0) {
      // Con `evaluate` y no con una etiqueta: la política de contenido del sitio puede bloquear la etiqueta.
      await page.evaluate(getFinderInjectionSource());
      described = (await page.evaluate(
        describeElementsSource(chosen.map((element) => element.index))
      )) as ElementDescription[];
    }
    const candidates = chosen.map(({ visibleText, tagName, position }, index): ElementCandidate => ({
      selector: described[index]!.selector,
      visibleText,
      tagName,
      position,
      section: described[index]!.section,
    }));
    const exactMatch = found.exactMatch ? candidates[0]! : null;
    const similarMatches = found.exactMatch ? candidates.slice(1) : candidates;
    if (exactMatch) {
      const shot = await captureDiscoveryScreenshot(page, exactMatch.selector);
      if (shot) sessions.get(sessionId)!.discoveryScreenshot = shot;
    }
    // Deja en el registro por qué no hubo coincidencia, sin depender de cómo lo explique el modelo. Nunca
    // incluye `visibleText` ni `description`, que pueden traer datos del sitio: solo cantidades y el
    // selector elegido cuando hay exactMatch.
    log.info(
      {
        event: 'find_element.result',
        sessionId,
        mode,
        candidateCount: elements.length,
        hasExactMatch: exactMatch !== null,
        exactMatchSelector: exactMatch?.selector,
        similarMatchCount: similarMatches.length,
      },
      'browser_find_element completado'
    );
    return { sessionId, exactMatch, similarMatches, patternMatches: [] };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'error desconocido buscando el elemento';
    if (looksLikeExternalBlock(message)) {
      log.warn(
        { event: 'find_element.blocked', sessionId, reason: message },
        'browser_find_element detectó un bloqueo externo real'
      );
      return {
        sessionId,
        exactMatch: null,
        similarMatches: [],
        patternMatches: [],
        blocked: { reason: BLOCKED_REASON },
      };
    }
    throw pageError(error, page);
  } finally {
    releaseSession(sessionId);
  }
}
