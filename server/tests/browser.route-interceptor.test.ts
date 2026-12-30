/** Cada contenedor recibe su propia vista previa, también en la prueba cruzada. */
import { describe, it, expect, vi } from 'vitest';
import type { Route } from 'playwright';
import { buildGtmRouteHandler } from '../src/browser/route-interceptor.js';

function fakeRoute(url: string, ok = true) {
  const continueFn = vi.fn().mockResolvedValue(undefined);
  return {
    route: {
      request: () => ({ url: () => url, response: async () => ({ ok: () => ok }) }),
      continue: continueFn,
    } as unknown as Route,
    continueFn,
  };
}

describe('buildGtmRouteHandler', () => {
  it('agrega gtm_auth y gtm_preview de la config única cuando no hay multi-contenedor', async () => {
    const handler = buildGtmRouteHandler({ authorizationCode: 'auth-1', environmentId: 'env-1' }, undefined, new Set());
    const { route, continueFn } = fakeRoute('https://www.googletagmanager.com/gtm.js?id=GTM-XXXX');

    await handler(route);

    const calledUrl = new URL(continueFn.mock.calls[0][0].url);
    expect(calledUrl.searchParams.get('gtm_auth')).toBe('auth-1');
    expect(calledUrl.searchParams.get('gtm_preview')).toBe('env-env-1');
    expect(calledUrl.searchParams.get('gtm_cookies_win')).toBe('x');
  });

  it('diferencia por id de contenedor cuando hay containerConfigs (QA cruzado)', async () => {
    const served = new Set<string>();
    const handler = buildGtmRouteHandler(
      { authorizationCode: 'default-auth', environmentId: 'default-env' },
      {
        'GTM-AAA': { authorizationCode: 'auth-a', environmentId: 'env-a' },
        'GTM-BBB': { authorizationCode: 'auth-b', environmentId: 'env-b' },
      },
      served
    );

    const { route: routeA, continueFn: continueA } = fakeRoute('https://www.googletagmanager.com/gtm.js?id=GTM-AAA');
    await handler(routeA);
    expect(new URL(continueA.mock.calls[0][0].url).searchParams.get('gtm_auth')).toBe('auth-a');

    const { route: routeB, continueFn: continueB } = fakeRoute('https://www.googletagmanager.com/gtm.js?id=GTM-BBB');
    await handler(routeB);
    expect(new URL(continueB.mock.calls[0][0].url).searchParams.get('gtm_auth')).toBe('auth-b');
    await vi.waitFor(() => expect([...served]).toEqual(['GTM-AAA', 'GTM-BBB']));
  });

  it('otro contenedor del sitio sigue igual: no recibe el código de este', async () => {
    const served = new Set<string>();
    const handler = buildGtmRouteHandler(
      { authorizationCode: 'default-auth', environmentId: 'default-env' },
      { 'GTM-AAA': { authorizationCode: 'auth-a', environmentId: 'env-a' } },
      served
    );
    const { route, continueFn } = fakeRoute('https://www.googletagmanager.com/gtm.js?id=GTM-UNKNOWN');

    await handler(route);

    expect(continueFn).toHaveBeenCalledWith();
    expect(served.size).toBe(0);
  });

  it('una carga que falla no cuenta como servida', async () => {
    const served = new Set<string>();
    await buildGtmRouteHandler(
      { authorizationCode: 'a', environmentId: '1' },
      undefined,
      served
    )(fakeRoute('https://www.googletagmanager.com/gtm.js?id=GTM-A', false).route);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(served.size).toBe(0);
  });
});
