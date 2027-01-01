/**
 * Mira una ruta: sus elementos, sus enlaces y lo que aparece al abrir menús, pestañas,
 * acordeones y ventanas. Solo pulsa lo que por su propia marca solo muestra contenido; lo demás
 * se anota sin pulsar. Mientras pulsa, ningún pedido que escriba llega al servidor.
 */
import type { Browser, BrowserContext, Page } from 'playwright';
import { isPlatformHitRequest, installLiveTrafficGuard, isSideEffectRequest } from './live-traffic-guard.js';
import { COLLECT_ELEMENTS, describeElementsSource, type CollectedPage } from './element-collector.js';
import { readDataLayer } from './datalayer.js';
import { hideEmails } from '../lib/email.js';
import { cleanResultText, recordEndpoints, templatePath, type ObservedEndpoint } from './endpoint-shape.js';
import { hasStopped } from './responsiveness.js';
import { looksLikeBlockPage, pageError } from './external-block.js';
import { getFinderInjectionSource } from './finder-injection.js';
import { gotoPublicUrl, isPageNavigation, newGuardedContext } from './navigation-guard.js';
import { answerConsent, contextOptionsFor, type ConsentChoice, type Viewport } from './page-conditions.js';
import type { CollectedElement, ElementDescription } from './types.js';

const SETTLE_MS = 500;
const SETTLE_ROUNDS = 8;
const AFTER_CLICK_MS = 400;
/** Lo que una página envía al cerrarse se ve un momento después. */
const AFTER_CLOSE_MS = 200;
const LEAVE_TIMEOUT_MS = 5_000;
export const MAX_ELEMENTS = 80;
const MAX_PRESSES = 15;
const MAX_NOT_PRESSED = 40;

export interface FoundElement {
  kind: CollectedElement['kind'];
  label: string;
  selector?: string;
  /** Lo que hubo que abrir para verlo. */
  revealedBy?: string;
  /** Solo formularios: cómo se envían y qué campos tienen. No se envían. */
  method?: string;
  action?: string;
  fields?: Array<{ name: string; type: string }>;
}

export interface NotPressed {
  label: string;
  reason: string;
}

export interface RouteVisit {
  elements: FoundElement[];
  links: string[];
  endpoints: Array<Omit<ObservedEndpoint, 'url'>>;
  notPressed: NotPressed[];
  dataLayerEvents: string[];
  storageKeys: string[];
  headings: string[];
  /** Forma de la página sin sus textos, para agrupar las que salen de la misma plantilla. */
  structure: string;
  endPath: string;
  /** Había un aviso de cookies y se respondió. */
  banner: boolean;
}

export type VisitResult = RouteVisit | { skipped: string; needsSession?: boolean };

/** Un correo o un número largo dentro de un texto visible no hace falta para nombrar el elemento. */
const cleanLabel = (text: string) =>
  hideEmails(text)
    .replace(/\d[\d\s.-]{5,}\d/g, '[número]')
    .slice(0, 80);

interface Trigger {
  id: number;
  label: string;
  reason: string | null;
}

/**
 * Corre dentro de la página. Decide por la marca del elemento: un envío de formulario o una casilla
 * cambian datos; `aria-expanded`, una pestaña o un `summary` solo muestran. Sin ninguna de las dos
 * señales, no se sabe. El nombre solo sirve para no pulsar: «Comprar» o «Cerrar sesión» pueden llevar
 * la marca de un menú y actuar con un GET, que no se detiene.
 */
function markTriggers(): Trigger[] {
  const out: Trigger[] = [];
  const scope = globalThis as unknown as { __gtmAgentTriggers?: number };
  const visible = (element: Element) => {
    const box = element.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && getComputedStyle(element).visibility !== 'hidden';
  };
  // Solo al principio: «¿Cómo comprar?» es una pregunta frecuente.
  const CHANGES =
    /^(borrar|eliminar|quitar|vaciar|enviar|cerrar (la )?sesion|salir|desconectar(se|me)?|delete|remove|clear|empty|send|submit|(log|sign) ?(out|off))\b/;
  const BUYS =
    /^(comprar(?! por\b)|pagar|finalizar|confirmar|(agregar|anadir|sumar) al? (?:(?:la|el) )?(carr|bols|cest)|(buy|pay|check ?out|place order|order now|confirm|add to (cart|bag|basket))\b)/;
  const plain = (text: string | null | undefined) =>
    (text ?? '')
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace(/^[^a-z]+/, '')
      .replace(/\s+/g, ' ');
  const selector =
    'button, summary, input[type=submit], input[type=button], input[type=image], input[type=reset], [role=button], [role=tab], [role=switch], [role=menuitem], [aria-expanded], [aria-haspopup], [data-toggle], [data-bs-toggle], [onclick], a[data-method], a[data-turbo-method]';
  for (const element of document.querySelectorAll(selector)) {
    if (
      element.hasAttribute('data-gtm-agent-trigger') ||
      element.hasAttribute('data-gtm-agent-consent') ||
      !visible(element)
    )
      continue;
    const tag = element.tagName.toLowerCase();
    const type = (element.getAttribute('type') ?? '').toLowerCase();
    const role = element.getAttribute('role') ?? '';
    const form = element.closest('form') ?? (element as HTMLButtonElement).form;
    const toggle = element.getAttribute('data-bs-toggle') ?? element.getAttribute('data-toggle') ?? '';
    const href = tag === 'a' ? (element.getAttribute('href') ?? '') : '';
    const controlled = element.getAttribute('aria-controls');
    const popup = element.getAttribute('aria-haspopup');
    const opens =
      tag === 'summary' ||
      role === 'tab' ||
      element.hasAttribute('aria-expanded') ||
      (popup !== null && popup !== 'false') ||
      /^(dropdown|collapse|tab|pill|modal|offcanvas)$/.test(toggle) ||
      Boolean(controlled && document.getElementById(controlled));
    let reason: string | null = null;
    if (element.matches('[data-method], [data-turbo-method], [data-confirm], [download]'))
      reason = 'está marcado para cambiar datos';
    else if (['submit', 'image', 'reset'].includes(type) || (tag === 'button' && form && !type))
      reason = 'envía o cambia un formulario';
    else if (['switch', 'checkbox', 'radio'].includes(role) || ['checkbox', 'radio'].includes(type))
      reason = 'cambia un dato';
    // Un enlace a otra página se recorre como ruta, no se pulsa.
    else if (href && !/^(#|javascript:)/i.test(href)) continue;
    else if (!opens) reason = 'no consta que solo muestre contenido';
    else if (
      tag !== 'summary' &&
      [
        (element as HTMLElement).innerText,
        ...['aria-label', 'title', 'value'].map((name) => element.getAttribute(name)),
      ]
        .map(plain)
        // Una pestaña «Comprar» junto a «Alquilar» solo filtra.
        .some((name) => CHANGES.test(name) || (role !== 'tab' && BUYS.test(name)))
    )
      reason = 'por su nombre, compra, envía, borra o cierra la sesión';
    else if (
      element.getAttribute('aria-expanded') === 'true' ||
      element.getAttribute('aria-selected') === 'true' ||
      element.closest('details[open] > summary')
    )
      continue;
    const label = (
      element.getAttribute('aria-label') ||
      (element as HTMLElement).innerText ||
      element.getAttribute('value') ||
      element.getAttribute('title') ||
      tag
    )
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80);
    const id = (scope.__gtmAgentTriggers = (scope.__gtmAgentTriggers ?? 0) + 1);
    element.setAttribute('data-gtm-agent-trigger', String(id));
    out.push({ id, label, reason });
  }
  return out;
}

/** Corre dentro de la página. */
function readPage() {
  const forms = [...document.querySelectorAll('form')].map((form) => {
    const submit = form.querySelector('button:not([type=button]), input[type=submit]');
    return {
      label: (
        form.getAttribute('aria-label') ||
        form.querySelector('legend, h1, h2, h3, h4')?.textContent ||
        (submit as HTMLElement | null)?.innerText ||
        submit?.getAttribute('value') ||
        'formulario'
      )
        .replace(/\s+/g, ' ')
        .trim(),
      method: (form.getAttribute('method') ?? 'get').toUpperCase(),
      action: new URL(form.getAttribute('action') ?? location.pathname, location.href).pathname,
      selector: form.id
        ? `#${CSS.escape(form.id)}`
        : form.getAttribute('name')
          ? `form[name="${form.getAttribute('name')}"]`
          : 'form',
      fields: [...form.querySelectorAll('input:not([type=hidden]), select, textarea')].slice(0, 30).map((field) => ({
        name: (field.getAttribute('name') || field.id || '').slice(0, 40),
        type: (field.getAttribute('type') ?? (field.tagName === 'INPUT' ? 'text' : field.tagName)).toLowerCase(),
      })),
    };
  });
  const keys = (storage: () => Storage) => {
    try {
      return Object.keys(storage());
    } catch {
      return [];
    }
  };
  return {
    forms,
    // Sin parámetros: un enlace que hace algo suele llevarlo ahí.
    links: [
      ...document.querySelectorAll(
        'a[href]:not([download]):not([data-method]):not([data-turbo-method]):not([data-confirm])'
      ),
    ].map((link) => (link as HTMLAnchorElement).href),
    headings: [...document.querySelectorAll('h1, h2')]
      .slice(0, 10)
      .map((heading) => (heading.textContent ?? '').replace(/\s+/g, ' ').trim()),
    structure: [
      ...(document.body?.querySelectorAll('h1,h2,h3,form,input,select,textarea,button,nav,table,ul,section,article') ??
        []),
    ]
      .map((element) => element.tagName)
      .join(' '),
    storageKeys: [...keys(() => localStorage), ...keys(() => sessionStorage)],
    hasPassword: [...document.querySelectorAll('input[type=password]')].some(
      (field) => field.getBoundingClientRect().width > 0
    ),
  };
}

export interface Explorer {
  visit: (url: string, isInScope: (url: string) => boolean) => Promise<VisitResult>;
  close: () => Promise<void>;
}

/** Un contexto por tamaño y respuesta de cookies: el aviso se contesta una vez. */
export async function createExplorer(browser: Browser, viewport: Viewport, consent: ConsentChoice): Promise<Explorer> {
  const context: BrowserContext = await newGuardedContext(browser, contextOptionsFor(viewport));
  // Los envíos a plataformas se detienen; al cargar, el sitio pide lo que pide a cualquier visita.
  let isPressing = false;
  // Al responder el aviso se frenan las escrituras, pero la página puede recargarse.
  let isAnswering = false;
  await installLiveTrafficGuard(context, [], {
    blockSiteWrites: false,
    isHoldingWrites: () => isPressing || isAnswering,
  });
  let answered = false;
  let attempts: string[] = [];
  await context.route('**/*', async (route) => {
    const request = route.request();
    const leaves = isPageNavigation(request);
    if (((isPressing || isAnswering) && isSideEffectRequest(request.method())) || (isPressing && leaves)) {
      if (!isPlatformHitRequest(request.url(), request.resourceType()) && isSideEffectRequest(request.method())) {
        attempts.push(`${request.method()} ${templatePath(new URL(request.url()).pathname)}`);
      }
      // Abortar así una navegación deja la página como estaba.
      return route.abort(leaves ? 'aborted' : 'blockedbyclient');
    }
    await route.fallback();
  });
  // Lo que viaja por un WebSocket no pasa por las intercepciones: al pulsar, no se reenvía.
  await context.routeWebSocket(/.*/, (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((message) => {
      if (isPressing || isAnswering) attempts.push('mensaje por WebSocket');
      else server.send(message);
    });
  });
  // tsx y esbuild envuelven las funciones con nombre en `__name`, que en la página no existe.
  await context.addInitScript({ content: 'globalThis.__name ||= function (fn) { return fn; };' });

  const settle = async (page: Page): Promise<CollectedPage> => {
    let last = (await page.evaluate(COLLECT_ELEMENTS)) as CollectedPage;
    for (let round = 0; round < SETTLE_ROUNDS; round += 1) {
      await page.waitForTimeout(SETTLE_MS);
      const current = (await page.evaluate(COLLECT_ELEMENTS)) as CollectedPage;
      const stable = current.elements.length === last.elements.length;
      last = current;
      if (stable) break;
    }
    return last;
  };

  async function visit(url: string, isInScope: (url: string) => boolean): Promise<VisitResult> {
    const page = await context.newPage();
    try {
      isPressing = false;
      isAnswering = false;
      attempts = [];
      page.on('popup', (popup) => void popup.close().catch(() => {}));
      const endpoints = recordEndpoints(page, () => ({}));
      let status = 200;
      page.on('response', (response) => {
        if (response.request().isNavigationRequest() && response.frame() === page.mainFrame())
          status = response.status();
      });
      try {
        await gotoPublicUrl(page, url);
      } catch (raw) {
        const error = pageError(raw);
        return {
          skipped: `no abrió: ${error instanceof Error ? error.message.split('\n')[0]!.slice(0, 200) : 'error'}`,
        };
      }
      if (status === 401 || status === 403) return { skipped: 'exige sesión', needsSession: true };
      if (status >= 400) return { skipped: `responde ${status}` };
      let collected = await settle(page);
      let info = await page.evaluate(readPage);
      const asked = new URL(url).pathname;
      const endPath = new URL(page.url()).pathname;
      if (!isInScope(page.url())) return { skipped: 'redirige fuera del alcance' };
      if (endPath !== asked && info.hasPassword) return { skipped: 'exige sesión', needsSession: true };
      if (looksLikeBlockPage(collected.notice)) return { skipped: 'parece una página de verificación o bloqueo' };

      isAnswering = true;
      if (!answered) answered = await answerConsent(page, consent);
      if (answered) collected = await settle(page);
      isAnswering = false;
      await page.evaluate(getFinderInjectionSource());

      const elements = new Map<string, FoundElement>();
      const links = new Set<string>();
      const add = async (current: CollectedPage, revealedBy?: string) => {
        const fresh = current.elements
          .filter(
            (item) =>
              item.kind !== 'form' && item.visibleText && !elements.has(`${item.kind}|${cleanLabel(item.visibleText)}`)
          )
          .slice(0, MAX_ELEMENTS - elements.size);
        if (fresh.length === 0) return;
        const described = (await page.evaluate(
          describeElementsSource(fresh.map((item) => item.index))
        )) as ElementDescription[];
        fresh.forEach((item, index) => {
          const label = cleanLabel(item.visibleText);
          elements.set(`${item.kind}|${label}`, {
            kind: item.kind,
            label,
            selector: described[index]!.selector,
            ...(revealedBy ? { revealedBy } : {}),
          });
        });
      };
      const readForms = (found: typeof info.forms) => {
        for (const form of found) {
          const label = cleanLabel(form.label);
          const action = templatePath(form.action);
          elements.set(`form|${form.method} ${action}|${label}`, {
            kind: 'form',
            label,
            selector: form.selector,
            method: form.method,
            action,
            fields: form.fields,
          });
        }
      };
      await add(collected);
      readForms(info.forms);
      info.links.forEach((link) => links.add(link));

      const notPressed = new Map<string, NotPressed>();
      const note = (label: string, reason: string) => {
        if (notPressed.size < MAX_NOT_PRESSED)
          notPressed.set(`${label}|${reason}`, { label: cleanLabel(label), reason });
      };
      let presses = 0;
      const queue = await page.evaluate(markTriggers);
      for (let next = 0; next < queue.length; next += 1) {
        const trigger = queue[next]!;
        if (trigger.reason) {
          note(trigger.label, trigger.reason);
          continue;
        }
        if (presses >= MAX_PRESSES) {
          note(trigger.label, `se llegó al tope de ${MAX_PRESSES} aperturas`);
          continue;
        }
        presses += 1;
        const before = attempts.length;
        isPressing = true;
        try {
          await page.click(`[data-gtm-agent-trigger="${trigger.id}"]`, { timeout: 3_000 });
          await page.waitForTimeout(AFTER_CLICK_MS);
        } catch {
          note(trigger.label, 'no se pudo pulsar');
          continue;
        }
        // Una vista que cambió sin recargar es otra ruta: se anota y se vuelve.
        const now = new URL(page.url()).pathname;
        if (now !== endPath) {
          links.add(page.url());
          await page.goBack({ timeout: 5_000 }).catch(() => {});
          continue;
        }
        if (attempts.length > before)
          note(trigger.label, `intentó escribir (${attempts.slice(before).join(', ')}); se detuvo`);
        await add((await page.evaluate(COLLECT_ELEMENTS)) as CollectedPage, cleanLabel(trigger.label));
        info = await page.evaluate(readPage);
        readForms(info.forms);
        info.links.forEach((link) => links.add(link));
        queue.push(...(await page.evaluate(markTriggers)));
        // Cierra la ventana o el menú abierto para que no tape lo siguiente.
        await page.keyboard.press('Escape');
      }

      // La respuesta de un pedido lento todavía puede estar llegando.
      await page.waitForTimeout(AFTER_CLICK_MS);
      const dataLayer = await readDataLayer(page).catch(() => []);
      return {
        elements: [...elements.values()],
        links: [...links],
        endpoints: (await endpoints.read()).map(({ url: full, path, ...rest }) => {
          const origin = new URL(full).origin;
          return { ...rest, path: origin === new URL(url).origin ? path : `${origin}${path}` };
        }),
        notPressed: [...notPressed.values()],
        dataLayerEvents: [
          ...new Set(
            dataLayer
              .map((entry) => (typeof entry.event === 'string' ? entry.event : ''))
              .filter((name) => name && !name.startsWith('gtm.'))
          ),
        ].slice(0, 30),
        storageKeys: info.storageKeys.slice(0, 30).map((key) => templatePath(key).slice(0, 80)),
        headings: info.headings.map((heading) => cleanResultText(heading)),
        structure: info.structure,
        endPath,
        banner: answered,
      };
    } catch (error) {
      // Sin navegador no hay recorrido; lo que falle en una página no detiene las demás.
      if (browser.isConnected?.() === false) throw error;
      // El texto del error puede venir de la página: no se repite.
      return { skipped: hasStopped(page) ? 'dejó de responder' : 'no se pudo leer la página' };
    } finally {
      // Al salir, la página todavía puede enviar lo que dejó pendiente una acción.
      // Se vacía antes de cerrarla: lo que envía una página ya cerrada puede pasar sin que nadie lo frene.
      // El freno se suelta en la visita siguiente.
      isPressing = true;
      await page.goto('about:blank', { timeout: LEAVE_TIMEOUT_MS }).catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, AFTER_CLOSE_MS));
      await page.close().catch(() => {});
    }
  }

  return { visit, close: () => context.close().catch(() => {}) };
}
