/**
 * Búsqueda de elementos en la página real para configurar un evento.
 */
import { randomUUID } from 'node:crypto';
import type { Page } from 'playwright';
import { findPatternMatches, matchElementsByDescription, toElementCandidates } from './element-finder.js';
import { getFinderInjectionSource } from './finder-injection.js';
import type { ElementCandidate, NetworkCall, PatternMatch, RawElementInfo } from './types.js';
import { childLogger } from '../lib/logger.js';
import { assertPublicHttpUrl } from '../lib/ssrf-guard.js';
import { gotoPublicUrl, newGuardedContext } from './navigation-guard.js';
import { looksLikeExternalBlock } from './external-block.js';
import { sessions, pendingBrowsers, evictStaleSessions, ensureEvictionTimerStarted, type BrowserLauncher, defaultLauncher } from './sessions.js';

const log = childLogger('browser.runner');

export interface FindElementResult {
  sessionId: string;
  exactMatch: ElementCandidate | null;
  similarMatches: ElementCandidate[];
  patternMatches: PatternMatch[];
  /**
   * Presente cuando `page.goto`/la búsqueda de candidatos falló de un modo
   * que pinta bloqueo externo (`looksLikeExternalBlock`, `external-block.ts`)
   * — antes esto salía como una excepción cruda, o peor, seguía de largo y
   * devolvía candidatos de la propia página de bloqueo sin avisar. Con esto
   * presente, `exactMatch`/`similarMatches`/`patternMatches` quedan vacíos:
   * nunca hay que confiar en ellos si `blocked` está seteado.
   */
  blocked?: { reason: string };
}

/** Roles ARIA que nos importan para "trackear un botón" — cubre `<button>`, `<a>`, `[role=button]`, `input[type=submit|button]`, todo por las reglas reales de accesibilidad (`page.getByRole`), no una lista de selectores CSS armada a mano. */
const CLICKABLE_ROLES = ['button', 'link'] as const;

interface ElementAnalysis {
  tagName: string;
  individualSelector: string;
  componentSignature: string | null;
  relativeSelector: string;
  /**
   * Selector + descripción corta de la sección/contenedor donde vive el
   * elemento (mismo ancestro que `componentSignature`) — `null` si no hay
   * ninguno clasificado. Pedido explícito del usuario ("REGLAS PARA
   * DESCUBRIMIENTO..."): el modelo tiene que poder razonar la sección ANTES
   * de dar el selector del elemento por bueno, igual que ya hace el flujo de
   * selección manual (`sdk/tracking-sdk.js`, `describeSection`) — antes esta
   * función calculaba el ancestro para `componentSignature` y lo descartaba,
   * nunca llegaba al modelo (ver `element-finder.ts`, `toElementCandidates`).
   */
  section: { selector: string; description: string } | null;
}

/**
 * Corre DENTRO del navegador vía `locator.evaluate` — arma en una sola
 * pasada (1) el selector CSS individual del elemento, (2) los datos para
 * agrupar patrones repetidos (modo "pattern" de `findElement`), y (3) el
 * contexto de la sección contenedora. Jerarquía de identificadores (sección 4
 * del plan de esta feature): id (corta la recursión) → primer atributo data-
 * → aria-label → tag + primera clase propia → tag + nth-of-type, último
 * recurso — usada como FALLBACK si `@medv/finder` (ver más abajo) no está
 * disponible o no encuentra selector a tiempo. Un fragmento aislado (ej. solo
 * ".product-card") no garantiza unicidad matemática — la garantía real es
 * el PATH completo encadenado con '>', mismo criterio que "Copiar selector"
 * de las devtools de Chrome.
 *
 * `componentSignature`: primera clase del ancestro clasificado más cercano
 * (tope 6 niveles) — agrupa instancias del mismo componente repetido (ver
 * findPatternMatches en element-finder.ts). `relativeSelector`: el elemento
 * en sí, misma jerarquía que el selector individual pero sin el path hacia
 * arriba — combinado con `componentSignature` como descendiente
 * (`.card boton`) arma el selector generalizado de un patrón. `section`: ese
 * mismo ancestro, pero con SU PROPIO selector + una descripción acotada de
 * sus hijos directos (nunca HTML crudo, tope de nodos, texto truncado —
 * mismo criterio que `describeSection`/`describePickNode` del flujo manual).
 *
 * A propósito nunca referencia `document`/tipos DOM (`HTMLElement`, etc.)
 * desde TypeScript — este backend no incluye la lib "dom" (ver
 * datalayer.ts) — todo el recorrido usa solo `element.parentElement`,
 * alcanzable desde el propio parámetro sin necesitar ningún global de DOM.
 * `globalThis.__gtmAgentFinder` sí es una referencia a un global real de la
 * PÁGINA (no de Node) — lo expone `getFinderInjectionSource()` (ver
 * finder-injection.ts) vía `page.addScriptTag` antes de esta pasada; el
 * nombre va repetido acá como string LITERAL (no importado) porque esta
 * función se serializa con `.toString()` y corre aislada (ver
 * `withNameShim` más abajo) — si el nombre del global cambia algún día, hay
 * que actualizar los dos lugares a mano.
 */
function analyzeElement(element: unknown): ElementAnalysis {
  interface El {
    id: string;
    tagName: string;
    className: string;
    textContent: string | null;
    attributes: ArrayLike<{ name: string; value: string }>;
    getAttribute(name: string): string | null;
    parentElement: El | null;
    children: ArrayLike<El>;
  }
  const el = element as El;

  function ownClasses(node: El): string[] {
    return (node.className || '').trim().split(/\s+/).filter(Boolean);
  }

  function firstDataAttribute(node: El): { name: string; value: string } | null {
    for (let i = 0; i < node.attributes.length; i += 1) {
      const attr = node.attributes[i];
      if (attr.name.startsWith('data-')) return attr;
    }
    return null;
  }

  function describeStep(node: El): string {
    if (node.id) return `#${node.id}`;
    const dataAttr = firstDataAttribute(node);
    if (dataAttr) return `[${dataAttr.name}="${dataAttr.value}"]`;
    const ariaLabel = node.getAttribute('aria-label');
    if (ariaLabel) return `[aria-label="${ariaLabel}"]`;
    const tag = node.tagName.toLowerCase();
    const classes = ownClasses(node);
    if (classes.length > 0) return `${tag}.${classes[0]}`;
    const parent = node.parentElement;
    if (!parent) return tag;
    const siblings = Array.from(parent.children).filter((child) => child.tagName === node.tagName);
    const index = siblings.indexOf(node) + 1;
    return `${tag}:nth-of-type(${index})`;
  }

  function fallbackPath(node: El): string {
    const steps: string[] = [];
    let current: El | null = node;
    while (current) {
      const step = describeStep(current);
      steps.unshift(step);
      if (step.startsWith('#')) break;
      current = current.parentElement;
    }
    return steps.join(' > ');
  }

  /** Selector único real (verificado contra el DOM), vía @medv/finder — cae al armado manual de arriba si el global no está o el paquete no encuentra selector a tiempo. Nunca rompe la búsqueda por esto. */
  function uniqueSelector(node: El): string {
    const finderFn = (globalThis as unknown as Record<string, ((input: unknown) => string) | undefined>)
      .__gtmAgentFinder;
    if (finderFn) {
      try {
        return finderFn(node);
      } catch {
        // sigue al fallback
      }
    }
    return fallbackPath(node);
  }

  function describeChild(node: El): string {
    const tag = node.tagName.toLowerCase();
    if (node.id) return `${tag}#${node.id}`;
    const classes = ownClasses(node);
    if (classes.length > 0) return `${tag}.${classes[0]}`;
    const dataAttr = firstDataAttribute(node);
    if (dataAttr) return `${tag}[${dataAttr.name}="${dataAttr.value}"]`;
    const text = (node.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    return text ? `${tag} "${text}"` : tag;
  }

  const MAX_SECTION_CHILDREN = 10;

  /** Nunca HTML crudo — cap de nodos y texto truncado, mismo criterio que `describeSection`/`describePickNode` en sdk/tracking-sdk.js (flujo de selección manual). */
  function describeSection(node: El): string {
    const allChildren = Array.from(node.children);
    const shown = allChildren.slice(0, MAX_SECTION_CHILDREN).map(describeChild);
    const rest = allChildren.length - shown.length;
    const more = rest > 0 ? `, +${rest} más` : '';
    return `${describeChild(node)} → [${shown.join(', ')}${more}]`;
  }

  let componentSignature: string | null = null;
  let sectionAncestor: El | null = null;
  let ancestor: El | null = el.parentElement;
  let depth = 0;
  while (ancestor && depth < 6) {
    const classes = ownClasses(ancestor);
    if (classes.length > 0) {
      componentSignature = classes[0];
      sectionAncestor = ancestor;
      break;
    }
    ancestor = ancestor.parentElement;
    depth += 1;
  }

  return {
    tagName: el.tagName.toLowerCase(),
    individualSelector: uniqueSelector(el),
    componentSignature,
    relativeSelector: describeStep(el),
    section: sectionAncestor
      ? { selector: uniqueSelector(sectionAncestor), description: describeSection(sectionAncestor) }
      : null,
  };
}

/**
 * `locator.evaluate()` serializa la función recibida a texto y la corre
 * DENTRO de la página — un contexto aislado sin acceso a nada del proceso
 * de Node, ni siquiera a helpers que el propio bundler haya inyectado
 * alrededor de la función. Bug real (2026-09-15, encontrado corriendo
 * `browser_find_element` de verdad contra un sitio real): `analyzeElement`
 * tiene funciones anidadas (`ownClasses`/`firstDataAttribute`/`describeStep`)
 * — corriendo con `tsx` (modo desarrollo, `npm run dev`), esbuild envuelve
 * CUALQUIER función anidada con nombre (declaración o arrow-const, probado
 * empíricamente ambos casos) con una llamada a un helper `__name(fn,
 * "nombre")` para preservar `Function.prototype.name` — ese helper vive en
 * el módulo de Node, nunca dentro de la página, así que evaluar el texto
 * tal cual explota con `ReferenceError: __name is not defined`. `npm run
 * build` compila con `tsc` puro (nunca esbuild), así que en producción este
 * bug no existe — pero rompía CUALQUIER prueba real de `browser_find_element`
 * corriendo localmente, sin que nada lo hubiera detectado hasta ahora.
 * Arreglo: reconstruir la función con un shim de `__name` (identidad — se
 * devuelve la misma función sin tocarla) definido DENTRO del mismo texto
 * evaluado, para que esas llamadas internas resuelvan solas sin importar
 * qué haya inyectado el bundler. Envuelto una sola vez al cargar el módulo,
 * no en cada llamada a `findElement`.
 */
function withNameShim<Fn extends (element: unknown) => unknown>(fn: Fn): Fn {
  return new Function('element', `const __name = (fn) => fn; return (${fn.toString()})(element);`) as unknown as Fn;
}

const safeAnalyzeElement = withNameShim(analyzeElement);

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
 * productos" (modo "pattern") sin que el usuario sepa CSS/IDs — busca
 * candidatos por rol ARIA (button/link, cubre íconos con solo `aria-label`)
 * y deja el matcheo por descripción a `element-finder.ts`, puro y testeable
 * aparte. Registra la sesión en el mismo `sessions` Map que usa el resto del
 * archivo — ante ambigüedad, `browser_screenshot(sessionId)` (tool ya
 * existente) sirve para mostrarle la página al usuario, sin ningún tool
 * nuevo para la captura.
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
  const browser = await launchBrowser();
  pendingBrowsers.set(browser, Date.now());
  const context = await newGuardedContext(browser);
  const page = await context.newPage();
  const networkCalls: NetworkCall[] = [];
  page.on('request', (request) => {
    networkCalls.push({ url: request.url(), method: request.method(), timestamp: Date.now() });
  });
  sessions.set(sessionId, { browser, context, page, networkCalls, lastUsedAt: Date.now(), inUse: true });
    pendingBrowsers.delete(browser);

  // Antes esto no tenía try/catch: un bloqueo externo (CAPTCHA, detección de
  // bot) o tiraba una excepción cruda hasta el handler MCP, o peor, page.goto
  // resolvía igual contra la página de bloqueo y esto seguía de largo
  // devolviendo candidatos de ESA página sin ningún aviso — el modelo
  // terminaba diciendo "no encontré el elemento" sin ninguna pista de que el
  // problema era un bloqueo, no que el elemento no existiera. La sesión ya
  // quedó registrada arriba de todos modos: `browser_screenshot(sessionId)`
  // sigue sirviendo para mostrarle al humano la página de bloqueo si hace
  // falta confirmar qué pasó.
  try {
    await gotoPublicUrl(page, baseUrl);
    // Inyecta @medv/finder una sola vez por página (no por candidato) —
    // ver finder-injection.ts. `analyzeElement` (más abajo) lo usa vía el
    // global que expone para el selector individual y el de la sección.
    await page.addScriptTag({ content: getFinderInjectionSource() });
    const viewport = page.viewportSize() ?? { width: 1280, height: 720 };

    const raw: RawElementInfo[] = [];
    for (const role of CLICKABLE_ROLES) {
      const locators = await page.getByRole(role).all();
      for (const locator of locators) {
        if (!(await locator.isVisible())) continue;
        const [textContent, ariaLabel, boundingBox, analysis] = await Promise.all([
          locator.textContent(),
          locator.getAttribute('aria-label'),
          locator.boundingBox(),
          locator.evaluate(safeAnalyzeElement),
        ]);
        const visibleText = (textContent ?? ariaLabel ?? '').trim();
        raw.push({
          selector: analysis.individualSelector,
          visibleText,
          tagName: analysis.tagName,
          boundingBox,
          componentSignature: analysis.componentSignature,
          relativeSelector: analysis.relativeSelector,
          section: analysis.section,
        });
      }
    }

    if (mode === 'pattern') {
      const patternMatches = findPatternMatches(raw, viewport, description);
      log.info(
        { event: 'find_element.result', sessionId, mode, candidateCount: raw.length, patternMatchCount: patternMatches.length },
        'browser_find_element (modo pattern) completado'
      );
      return { sessionId, exactMatch: null, similarMatches: [], patternMatches };
    }

    const candidates = toElementCandidates(raw, viewport);
    const { exactMatch, similarMatches } = matchElementsByDescription(candidates, description);
    if (exactMatch) {
      const shot = await captureDiscoveryScreenshot(page, exactMatch.selector);
      if (shot) sessions.get(sessionId)!.discoveryScreenshot = shot;
    }
    // Pedido explícito del usuario (2026-09-16): sin esto, la única forma de
    // saber por qué el chat mandó a selección manual era leer la respuesta
    // en lenguaje simple del modelo — que puede estar mal (hallazgo real de
    // esta sesión: dijo "el sitio bloqueó la verificación" cuando en
    // realidad `browser_find_element` nunca devolvió `blocked`, el problema
    // real era ambigüedad, sin exactMatch). Nunca loguea `visibleText`/
    // `description` completos (podrían tener datos reales del sitio del
    // cliente) — solo cantidades y el selector elegido cuando hay exactMatch.
    log.info(
      {
        event: 'find_element.result',
        sessionId,
        mode,
        candidateCount: raw.length,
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
      log.warn({ event: 'find_element.blocked', sessionId, reason: message }, 'browser_find_element detectó un bloqueo externo real');
      return {
        sessionId,
        exactMatch: null,
        similarMatches: [],
        patternMatches: [],
        blocked: { reason: 'Puede haber un bloqueo externo, como un CAPTCHA o una detección de bots.' },
      };
    }
    throw error;
  }
}
