/**
 * Mira lo que hace una página más allá de lo que se ve: qué guarda, qué pide a su servidor, qué
 * mensajes recibe de otras ventanas y qué cambia al repetir una acción. Sirve para elegir la señal
 * de un evento cuando el DOM no alcanza.
 *
 * De lo guardado nunca devuelve valores, solo nombres, formas y qué cambió: ahí suele haber tokens y
 * datos personales. De un pedido, solo el valor de los campos que dicen el resultado (ver endpoint-shape.ts).
 */
import { assertPublicHttpUrl } from '../lib/ssrf-guard.js';
import { readDataLayer } from './datalayer.js';
import { installLiveTrafficGuard, installWriteHold } from './live-traffic-guard.js';
import type { Page } from 'playwright';
import { pageError } from './external-block.js';
import { gotoPublicUrl, newGuardedContext } from './navigation-guard.js';
import { performInteraction } from './qa-interactions.js';
import { closeBrowser, defaultLauncher, openBrowser, pendingBrowsers, type BrowserLauncher } from './sessions.js';
import {
  cleanName,
  cleanResultText,
  recordEndpoints,
  templatePath,
  templateUrl,
  type ObservedEndpoint,
} from './endpoint-shape.js';
import { answerConsent, contextOptionsFor, type ConsentChoice, type Viewport } from './page-conditions.js';
import { applyResponseSimulation, assertSimulationRules } from './response-simulator.js';
import type { SimulationRule } from './simulation-types.js';
import type { Interaction } from './types.js';

const SETTLE_MS = 1_500;
const MAX_LIST = 40;

type ValueType = 'número' | 'texto' | 'sí o no' | 'vacío' | 'lista' | 'objeto';
type PathChange = 'nuevo' | 'quitado' | 'cambió' | 'subió' | 'bajó';

/** Un dato guardado, aplanado: el camino dentro del JSON y qué tipo de valor tiene. */
interface FlatValue {
  type: ValueType;
  /** Solo para comparar antes y después. No sale del servidor. */
  mark: string | number;
}
type Snapshot = Record<'localStorage' | 'sessionStorage', Record<string, Record<string, FlatValue>>>;

export interface StoredKey {
  key: string;
  /** Caminos para leer el dato, como `user.balance`. Vacío si no es JSON. */
  paths: Array<{ path: string; type: ValueType }>;
}

export interface PageObservation {
  startUrl: string;
  endUrl: string;
  /** Rutas por las que pasó sin recargar la página. */
  routeChanges: string[];
  stored: { localStorage: StoredKey[]; sessionStorage: StoredKey[]; cookies: string[] };
  /** Lo que cambió después de las acciones. Sin acciones queda vacío. */
  changes: Array<{
    where: 'localStorage' | 'sessionStorage' | 'cookie';
    key: string;
    change: 'nuevo' | 'quitado' | 'cambió';
    paths: Array<{ path: string; change: PathChange }>;
  }>;
  /** Pedidos al servidor, sin parámetros de la dirección: su forma y, de lo recibido, el resultado. */
  requests: Array<
    Omit<ObservedEndpoint, 'path'> & { when: 'al cargar' | 'tras las acciones'; simulated?: SimulationRule['outcome'] }
  >;
  /** Mensajes de otras ventanas o de un iframe. */
  messages: Array<{ origin: string; type: string | null; keys: string[]; count: number }>;
  dataLayerEvents: string[];
  /** Avisos, errores y ventanas que aparecieron tras las acciones. */
  appeared: Array<{ kind: string; selector: string; text: string }>;
  notes: string[];
}

/** Corre dentro de la página. */
function installRecorders(): void {
  const scope = globalThis as unknown as Record<string, unknown>;
  const seen = { messages: [] as unknown[], routes: [] as string[], appeared: [] as unknown[] };
  Object.defineProperty(scope, '__pageObserver', { value: seen });
  const clip = (text: string, max: number) => text.replace(/\s+/g, ' ').trim().slice(0, max);
  globalThis.addEventListener('message', (event: MessageEvent) => {
    let data: unknown = event.data;
    if (typeof data === 'string') {
      try {
        data = JSON.parse(data);
      } catch {
        data = null;
      }
    }
    const record = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
    const type = [record.type, record.event, record.eventType, record.action].find(
      (value) => typeof value === 'string'
    ) as string | undefined;
    if (seen.messages.length < 200)
      seen.messages.push({
        origin: event.origin,
        type: type ? clip(type, 80) : null,
        keys: Object.keys(record)
          .slice(0, 12)
          .map((key) => clip(key, 40)),
      });
  });
  const note = () => {
    if (seen.routes.at(-1) !== location.pathname && seen.routes.length < 50) seen.routes.push(location.pathname);
  };
  for (const name of ['pushState', 'replaceState'] as const) {
    const original = history[name].bind(history);
    history[name] = (...args: Parameters<History['pushState']>) => {
      original(...args);
      note();
    };
  }
  globalThis.addEventListener('popstate', note);
  const NOTICES =
    '[role="alert"],[role="status"],[role="dialog"],[aria-modal="true"],[data-toast],[class*="toast" i],[class*="snackbar" i],[class*="error" i],[class*="alert" i],[class*="modal" i]';
  const describe = (element: Element) => {
    const role = element.getAttribute('role');
    const dataAttr = [...element.attributes].find(
      (attribute) => attribute.name.startsWith('data-') && attribute.value.length < 30
    );
    const className =
      typeof element.className === 'string'
        ? element.className.split(/\s+/).find((name) => /toast|snackbar|error|alert|modal/i.test(name))
        : undefined;
    const selector = role
      ? `[role="${role}"]`
      : dataAttr
        ? `[${dataAttr.name}${dataAttr.value ? `="${dataAttr.value}"` : ''}]`
        : className
          ? `[class*="${className.replace(/[_-]{1,2}[A-Za-z0-9]{5,}$/, '')}"]`
          : element.tagName.toLowerCase();
    const kind =
      role === 'dialog' || element.getAttribute('aria-modal') === 'true' || /modal/i.test(className ?? '')
        ? 'ventana'
        : /error/i.test(className ?? '')
          ? 'error'
          : 'aviso';
    return { kind, selector, text: clip(element.textContent ?? '', 500) };
  };
  const start = () => {
    new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (!(node instanceof Element) || seen.appeared.length >= 15) continue;
          const found = node.matches(NOTICES) ? node : node.querySelector(NOTICES);
          if (found && (found.textContent ?? '').trim()) seen.appeared.push(describe(found));
        }
      }
    }).observe(document.documentElement, { childList: true, subtree: true });
  };
  if (document.documentElement) start();
  else document.addEventListener('DOMContentLoaded', start);
}

/** Corre dentro de la página. Devuelve la forma de cada dato y una marca para saber si cambió. */
function takeSnapshot(): Snapshot {
  const hash = (text: string) => {
    let value = 5381;
    for (let index = 0; index < text.length; index++) value = ((value << 5) + value + text.charCodeAt(index)) | 0;
    return `${text.length}:${value}`;
  };
  const flatten = (value: unknown, path: string, out: Record<string, FlatValue>, depth: number): void => {
    if (Object.keys(out).length >= 60) return;
    if (value === null || value === undefined) out[path] = { type: 'vacío', mark: '' };
    else if (typeof value === 'number') out[path] = { type: 'número', mark: value };
    else if (typeof value === 'boolean') out[path] = { type: 'sí o no', mark: String(value) };
    else if (typeof value === 'string') out[path] = { type: 'texto', mark: hash(value) };
    else if (Array.isArray(value)) {
      out[`${path}.length`] = { type: 'número', mark: value.length };
      if (value.length > 0 && depth < 5) flatten(value[0], `${path}[0]`, out, depth + 1);
    } else if (depth >= 5) out[path] = { type: 'objeto', mark: hash(JSON.stringify(value)) };
    else
      for (const [key, item] of Object.entries(value as object).slice(0, 40))
        flatten(item, path ? `${path}.${key}` : key, out, depth + 1);
  };
  const read = (storage: Storage): Record<string, Record<string, FlatValue>> => {
    const result: Record<string, Record<string, FlatValue>> = {};
    for (let index = 0; index < Math.min(storage.length, 80); index++) {
      const key = storage.key(index);
      if (key === null) continue;
      const raw = storage.getItem(key) ?? '';
      const flat: Record<string, FlatValue> = {};
      try {
        const parsed: unknown = /^[[{]/.test(raw.trim()) ? JSON.parse(raw) : undefined;
        if (parsed && typeof parsed === 'object') flatten(parsed, '', flat, 0);
      } catch {
        // No es JSON: se trata como un texto suelto.
      }
      if (Object.keys(flat).length === 0)
        flat[''] = /^-?\d+(\.\d+)?$/.test(raw.trim())
          ? { type: 'número', mark: Number(raw) }
          : { type: 'texto', mark: hash(raw) };
      result[key.slice(0, 80)] = flat;
    }
    return result;
  };
  const safe = (pick: () => Storage) => {
    try {
      return read(pick());
    } catch {
      return {};
    }
  };
  return { localStorage: safe(() => localStorage), sessionStorage: safe(() => sessionStorage) };
}

/** El valor de un atributo puede ser un dato de la persona: sin él, el selector sigue sirviendo. */
const cleanSelector = (selector: string): string =>
  selector.replace(/="([^"]*)"\]$/, (all, value: string) =>
    cleanName(value) === value && cleanResultText(value) === value ? all : ']'
  );

const shapeOf = (flat: Record<string, FlatValue>): StoredKey['paths'] =>
  Object.entries(flat)
    .filter(([path]) => path !== '')
    .map(([path, value]) => ({ path: path.replace(/^\./, ''), type: value.type }))
    .map((item) => ({ ...item, path: cleanName(item.path) }));

function diffKey(
  before: Record<string, FlatValue> | undefined,
  after: Record<string, FlatValue> | undefined
): Array<{ path: string; change: PathChange }> {
  const paths = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  return [...paths].flatMap((path) => {
    const [old, now] = [before?.[path], after?.[path]];
    if (old && now && old.mark === now.mark) return [];
    const change: PathChange = !old
      ? 'nuevo'
      : !now
        ? 'quitado'
        : typeof old.mark === 'number' && typeof now.mark === 'number'
          ? now.mark > old.mark
            ? 'subió'
            : 'bajó'
          : 'cambió';
    return [{ path: cleanName(path.replace(/^\./, '')), change }];
  });
}

export async function observePage(
  baseUrl: string,
  interactions: readonly Interaction[] = [],
  {
    launchBrowser = defaultLauncher,
    signal,
    viewport,
    consent,
    simulate = [],
  }: {
    launchBrowser?: BrowserLauncher;
    signal?: AbortSignal;
    viewport?: Viewport;
    consent?: ConsentChoice;
    simulate?: readonly SimulationRule[];
  } = {}
): Promise<PageObservation> {
  await assertPublicHttpUrl(baseUrl);
  assertSimulationRules(simulate);
  const browser = await openBrowser(launchBrowser);
  let opened: Page | undefined;
  try {
    signal?.throwIfAborted();
    const context = await newGuardedContext(browser, contextOptionsFor(viewport));
    // Los envíos a plataformas se detienen; los pedidos del propio sitio siguen, para verlo funcionar.
    await installLiveTrafficGuard(context, [], {
      blockSiteWrites: false,
      isHoldingWrites: () => writes.isHolding,
    });
    const writes = await installWriteHold(context);
    await context.addInitScript(installRecorders);
    const page = (opened = await context.newPage());
    let phase: 'al cargar' | 'tras las acciones' = 'al cargar';
    const simulation = await applyResponseSimulation(page, simulate);
    const endpoints = recordEndpoints(page, (request) => {
      const simulated = simulation.outcomeOf(request);
      return {
        when: phase,
        ...(simulated ? { simulated } : {}),
        ...(writes.held.has(request) ? { blocked: true } : {}),
      };
    });

    await gotoPublicUrl(page, baseUrl);
    await page.waitForTimeout(SETTLE_MS);
    const notes: string[] = [];
    if (consent) {
      writes.isHolding = true;
      if (!(await answerConsent(page, consent))) notes.push('No se encontró un aviso de cookies que responder.');
      writes.isHolding = false;
    }
    const startUrl = page.url();
    const before = await page.evaluate(takeSnapshot);
    const cookiesBefore = new Map((await context.cookies()).map((cookie) => [cookie.name, cookie.value]));
    const marks = await page.evaluate(() => {
      const seen = (globalThis as unknown as { __pageObserver: { appeared: unknown[] } }).__pageObserver;
      return { appeared: seen.appeared.length, page: performance.timeOrigin };
    });

    phase = 'tras las acciones';
    // Desde aquí nada que escriba llega al sitio: repetir una acción no envía ni compra.
    writes.isHolding = interactions.length > 0;
    for (const interaction of interactions) {
      signal?.throwIfAborted();
      try {
        await performInteraction(page, interaction);
      } catch (raw) {
        const error = pageError(raw);
        notes.push(
          `No se pudo repetir una acción (${interaction.type}): ${error instanceof Error ? error.message.split('\n')[0]!.slice(0, 160) : 'error desconocido'}. Lo de después no se observó.`
        );
        break;
      }
    }
    if (interactions.length > 0) await page.waitForTimeout(SETTLE_MS);

    if (writes.heldMessages > 0)
      notes.push(
        `Se detuvieron ${writes.heldMessages} mensajes por WebSocket: lo que dependa de su respuesta no se observó.`
      );

    const after = await page.evaluate(takeSnapshot);
    const cookiesAfter = new Map((await context.cookies()).map((cookie) => [cookie.name, cookie.value]));
    const seen = await page.evaluate(() => {
      const record = (
        globalThis as unknown as { __pageObserver?: { messages: unknown[]; routes: string[]; appeared: unknown[] } }
      ).__pageObserver;
      return record
        ? { messages: record.messages, routes: record.routes, appeared: record.appeared, page: performance.timeOrigin }
        : null;
    });
    // Una navegación con recarga empieza otra página: lo anterior ya no está.
    if (!seen) notes.push('La página no dejó instalar los observadores: faltan los mensajes y los avisos.');
    const dataLayer = await readDataLayer(page).catch(() => []);

    const changes: PageObservation['changes'] = [];
    if (interactions.length > 0) {
      for (const where of ['localStorage', 'sessionStorage'] as const) {
        for (const key of new Set([...Object.keys(before[where]), ...Object.keys(after[where])])) {
          const paths = diffKey(before[where][key], after[where][key]);
          if (paths.length === 0) continue;
          changes.push({
            where,
            key: cleanName(key),
            change: !before[where][key] ? 'nuevo' : !after[where][key] ? 'quitado' : 'cambió',
            paths: paths.filter((item) => item.path !== '').slice(0, MAX_LIST),
          });
        }
      }
      for (const name of new Set([...cookiesBefore.keys(), ...cookiesAfter.keys()])) {
        if (cookiesBefore.get(name) === cookiesAfter.get(name)) continue;
        changes.push({
          where: 'cookie',
          key: cleanName(name),
          change: !cookiesBefore.has(name) ? 'nuevo' : !cookiesAfter.has(name) ? 'quitado' : 'cambió',
          paths: [],
        });
      }
    }

    const messages = new Map<string, PageObservation['messages'][number]>();
    for (const raw of (seen?.messages ?? []) as Array<{ origin: string; type: string | null; keys: string[] }>) {
      const item = {
        origin: raw.origin,
        type: raw.type && cleanName(raw.type),
        keys: raw.keys.map((key) => cleanName(key, 40)),
      };
      const key = `${item.origin} ${item.type} ${item.keys.join(',')}`;
      const known = messages.get(key);
      if (known) known.count += 1;
      else messages.set(key, { ...item, count: 1 });
    }
    const list = (where: 'localStorage' | 'sessionStorage'): StoredKey[] =>
      Object.entries(after[where])
        .slice(0, MAX_LIST)
        .map(([key, flat]) => ({ key: cleanName(key), paths: shapeOf(flat).slice(0, MAX_LIST) }));
    return {
      startUrl: templateUrl(startUrl),
      endUrl: templateUrl(page.url()),
      routeChanges: (seen?.routes ?? []).map(templatePath),
      stored: {
        localStorage: list('localStorage'),
        sessionStorage: list('sessionStorage'),
        cookies: [...cookiesAfter.keys()].slice(0, MAX_LIST).map((name) => cleanName(name)),
      },
      changes: changes.slice(0, MAX_LIST),
      requests: (await endpoints.read()).slice(0, MAX_LIST).map(({ path: _path, ...request }) => request),
      messages: [...messages.values()].slice(0, MAX_LIST),
      dataLayerEvents: [
        ...new Set(
          dataLayer
            .map((entry) => (typeof entry.event === 'string' ? entry.event : ''))
            .filter((name) => name && !name.startsWith('gtm.'))
        ),
      ]
        .slice(0, MAX_LIST)
        .map((name) => cleanName(name)),
      appeared: ((seen?.appeared ?? []) as PageObservation['appeared'])
        .slice(interactions.length > 0 && seen?.page === marks.page ? marks.appeared : 0)
        .map(({ kind, selector, text }) => ({
          kind,
          selector: cleanSelector(selector),
          text: cleanResultText(text),
        })),
      notes,
    };
  } catch (error) {
    throw pageError(error, opened);
  } finally {
    pendingBrowsers.delete(browser);
    await closeBrowser(browser);
  }
}
