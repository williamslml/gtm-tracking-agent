/**
 * Ver ARCHITECTURE.md sección 7.3 (interceptor) y 12.3 (QA cruzado multi-contenedor).
 */
import { describe, it, expect, vi } from 'vitest';
import type { Route } from 'playwright';
import { buildGtmRouteHandler } from '../src/browser/route-interceptor.js';

function fakeRoute(url: string) {
  const continueFn = vi.fn().mockResolvedValue(undefined);
  return {
    route: { request: () => ({ url: () => url }), continue: continueFn } as unknown as Route,
    continueFn,
  };
}

describe('buildGtmRouteHandler', () => {
  it('agrega gtm_auth y gtm_preview de la config única cuando no hay multi-contenedor', async () => {
    const handler = buildGtmRouteHandler({ authorizationCode: 'auth-1', environmentId: 'env-1' });
    const { route, continueFn } = fakeRoute('https://www.googletagmanager.com/gtm.js?id=GTM-XXXX');

    await handler(route);

    const calledUrl = new URL(continueFn.mock.calls[0][0].url);
    expect(calledUrl.searchParams.get('gtm_auth')).toBe('auth-1');
    expect(calledUrl.searchParams.get('gtm_preview')).toBe('env-env-1');
    expect(calledUrl.searchParams.get('gtm_cookies_win')).toBe('x');
  });

  it('diferencia por id de contenedor cuando hay containerConfigs (QA cruzado)', async () => {
    const handler = buildGtmRouteHandler(
      { authorizationCode: 'default-auth', environmentId: 'default-env' },
      {
        'GTM-AAA': { authorizationCode: 'auth-a', environmentId: 'env-a' },
        'GTM-BBB': { authorizationCode: 'auth-b', environmentId: 'env-b' },
      }
    );

    const { route: routeA, continueFn: continueA } = fakeRoute('https://www.googletagmanager.com/gtm.js?id=GTM-AAA');
    await handler(routeA);
    expect(new URL(continueA.mock.calls[0][0].url).searchParams.get('gtm_auth')).toBe('auth-a');

    const { route: routeB, continueFn: continueB } = fakeRoute('https://www.googletagmanager.com/gtm.js?id=GTM-BBB');
    await handler(routeB);
    expect(new URL(continueB.mock.calls[0][0].url).searchParams.get('gtm_auth')).toBe('auth-b');
  });

  it('cae a la config por defecto si el id no está en containerConfigs', async () => {
    const handler = buildGtmRouteHandler(
      { authorizationCode: 'default-auth', environmentId: 'default-env' },
      { 'GTM-AAA': { authorizationCode: 'auth-a', environmentId: 'env-a' } }
    );
    const { route, continueFn } = fakeRoute('https://www.googletagmanager.com/gtm.js?id=GTM-UNKNOWN');

    await handler(route);

    expect(new URL(continueFn.mock.calls[0][0].url).searchParams.get('gtm_auth')).toBe('default-auth');
  });
});
