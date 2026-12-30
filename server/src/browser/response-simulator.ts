/**
 * Respuestas inventadas para los pedidos del sitio: el navegador las entrega y el servidor nunca
 * recibe el pedido. Sirve para probar un éxito, un error o una caída sin provocarlos de verdad.
 */
import type { Page, Request, Route } from 'playwright';
import { AppError } from '../lib/errors.js';
import { routePatternMatches } from '../gtm/container-roles.js';
import { isPlatformHitRequest } from './live-traffic-guard.js';
import type { SimulationRule } from './simulation-types.js';

export type { SimulationRule };

const MAX_RULES = 10;
const SLOW_MS = 8_000;

const DEFAULTS: Record<Exclude<SimulationRule['outcome'], 'offline'>, { status: number; body: string }> = {
  success: { status: 200, body: '{"success":true,"ok":true,"status":"success"}' },
  error: {
    status: 500,
    body: '{"success":false,"ok":false,"status":"error","error":{"code":"simulated_error","message":"Simulated error"}}',
  },
  // Un HTTP correcto también puede traer un rechazo.
  rejected: {
    status: 200,
    body: '{"success":false,"ok":false,"status":"rejected","error":{"code":"simulated_rejection","message":"Simulated rejection"}}',
  },
  slow: { status: 200, body: '{"success":true,"ok":true,"status":"success"}' },
  empty: { status: 200, body: '' },
  custom: { status: 200, body: '' },
};

export function assertSimulationRules(rules: readonly SimulationRule[]): void {
  if (rules.length > MAX_RULES)
    throw new AppError('VALIDATION_ERROR', `Se simulan hasta ${MAX_RULES} respuestas por prueba.`);
  for (const rule of rules) {
    if (!rule.path.startsWith('/'))
      throw new AppError('VALIDATION_ERROR', `El path de una simulación empieza con /: "${rule.path.slice(0, 100)}".`);
    // Una redirección la seguiría el navegador y sí llegaría al servidor.
    if (
      rule.status !== undefined &&
      !(
        Number.isInteger(rule.status) &&
        rule.status >= 200 &&
        rule.status <= 599 &&
        (rule.status < 300 || rule.status > 399)
      )
    ) {
      throw new AppError('VALIDATION_ERROR', 'El status de una simulación es 2xx, 4xx o 5xx.');
    }
  }
}

export interface SimulationLog {
  /** Qué se respondió en este lugar del servidor, sin parámetros. */
  outcomeOf: (request: Request) => SimulationRule['outcome'] | undefined;
}

export async function applyResponseSimulation(page: Page, rules: readonly SimulationRule[]): Promise<SimulationLog> {
  assertSimulationRules(rules);
  const answered = new WeakMap<Request, SimulationRule['outcome']>();
  const ruleFor = (request: Request): SimulationRule | undefined => {
    const type = request.resourceType();
    const isCall = type === 'fetch' || type === 'xhr' || (type === 'document' && request.method() !== 'GET');
    if (!isCall || isPlatformHitRequest(request.url(), type)) return undefined;
    const { pathname } = new URL(request.url());
    return rules.find(
      (rule) =>
        routePatternMatches(rule.path, pathname) && (!rule.method || rule.method.toUpperCase() === request.method())
    );
  };
  const handle = async (route: Route): Promise<void> => {
    const request = route.request();
    const rule = ruleFor(request);
    if (!rule) return route.fallback();
    answered.set(request, rule.outcome);
    if (rule.outcome === 'offline') return route.abort('internetdisconnected');
    const base = DEFAULTS[rule.outcome];
    const body = rule.body ?? base.body;
    const origin = request.headers().origin;
    if (rule.outcome === 'slow') await new Promise((resolve) => setTimeout(resolve, SLOW_MS));
    // La página pudo cerrarse mientras se esperaba.
    await route
      .fulfill({
        status: rule.status ?? base.status,
        contentType: /^\s*[[{]/.test(body) ? 'application/json' : 'text/plain; charset=utf-8',
        headers: origin ? { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true' } : {},
        body,
      })
      .catch(() => {});
  };
  if (rules.length > 0) {
    // En la página gana a las intercepciones del contexto; en el contexto cubre las ventanas que abra.
    await page.context().route('**/*', handle);
    await page.route('**/*', handle);
  }
  return { outcomeOf: (request) => answered.get(request) };
}
