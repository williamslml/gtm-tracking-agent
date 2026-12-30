/** Un sitio local y las propiedades registradas para probar el inventario de rutas. */
import { vi } from 'vitest';
import { inventoryRoutes } from '../../src/browser/route-inventory.js';
import { registerProperty } from '../../src/gtm/client.js';
import { setContainerRole } from '../../src/gtm/container-roles.js';
import { localServer, REAL_BROWSER_TIMEOUT_MS, sharedBrowser } from './browser.js';

vi.setConfig({ testTimeout: REAL_BROWSER_TIMEOUT_MS * 3, hookTimeout: REAL_BROWSER_TIMEOUT_MS });

export const page = (body: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>@media (max-width: 500px) { .wide { display: none } } @media (min-width: 501px) { .narrow { display: none } }</style></head><body>${body}</body></html>`;

export const shared = sharedBrowser();
/** Lo que el sitio recibió. */
export const requests: string[] = [];
export const serve = (pages: Record<string, string>, extra: Record<string, () => [number, string, string]> = {}) =>
  localServer((request, response) => {
    const path = request.url!.split('?')[0]!;
    requests.push(`${request.method} ${path}`);
    if (path.startsWith('/api/'))
      return void response
        .writeHead(200, { 'content-type': 'application/json' })
        .end('{"ok":true,"items":[{"price":10}]}');
    const custom = extra[path]?.();
    if (custom)
      return void response.writeHead(custom[0], { location: custom[1], 'content-type': 'text/html' }).end(custom[2]);
    const found = pages[path];
    response.writeHead(found === undefined ? 404 : 200, { 'content-type': 'text/html' }).end(found ?? '');
  });

export const register = async (alias: string, baseUrl: string, routes?: string[]) => {
  await registerProperty({
    alias,
    client: 'Cliente',
    accountId: '1',
    containerId: { tienda: '1', consultorio: '2' }[alias] ?? '3',
    baseUrl,
  });
  if (routes)
    await setContainerRole(alias, { roles: ['builder'], scope: { type: 'routes', routes } }, 'persona@ejemplo.com');
};
export const run = (
  alias: string,
  input: Parameters<typeof inventoryRoutes>[1] = {},
  options: Partial<NonNullable<Parameters<typeof inventoryRoutes>[2]>> = {}
) =>
  inventoryRoutes(alias, input, {
    launchBrowser: shared.launcher,
    sources: async () => ({ paths: [], notReviewed: [] }),
    ...options,
  });
