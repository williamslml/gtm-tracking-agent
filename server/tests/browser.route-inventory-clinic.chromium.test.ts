/** Inventario de rutas de un consultorio. Con navegador real. */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

const HOSTS = vi.hoisted(() => new Set(['public.test', 'otro.test']));
vi.mock('../src/lib/ssrf-guard.js', async (importOriginal) => {
  const { guardWithLocalHosts } = await import('./helpers/browser.js');
  return guardWithLocalHosts(await importOriginal<typeof import('../src/lib/ssrf-guard.js')>(), HOSTS);
});

import type { LocalServer } from './helpers/browser.js';
import { page, register, requests, run, serve, shared } from './helpers/route-inventory.js';

const CLINIC: Record<string, string> = {
  '/': page(`<h1>Consultorio</h1><div role="tablist"><button role="tab" aria-selected="true">Adultos</button><button role="tab" aria-selected="false" onclick="document.getElementById('kids').hidden=false">Niños</button></div><div id="kids" hidden><a href="/pediatria">Pediatría</a></div>
    <details><summary>Horarios</summary><a href="/horarios">Ver horarios</a></details><button type="button" onclick="fetch('/api/turno', {method:'POST'})">Tomar turno</button><a href="/baja" data-method="delete">Dar de baja</a>`),
  '/pediatria': page('<h1>Pediatría</h1>'),
  '/horarios': page('<h1>Horarios</h1><script>fetch("/api/horarios")</script>'),
};

let clinic: LocalServer;
beforeAll(async () => {
  clinic = await serve(CLINIC);
});
beforeEach(() => {
  requests.length = 0;
});
afterAll(async () => {
  await shared.close();
  clinic.close();
});

it('en el consultorio abre pestañas y acordeones, y continúa donde quedó', async () => {
  await register('consultorio', `http://public.test:${clinic.port}/`);
  const first = await run('consultorio', { limit: 1 });
  expect(first.groups.flatMap((group) => group.paths)).toEqual(['/']);
  expect(first.total).toBeGreaterThan(1);
  expect(first.nextOffset).toBe(1);
  expect(first.groups[0]!.consent).toEqual(['accept']);
  expect(first.groups[0]!.notPressed.map((item) => item.label)).toContain('Tomar turno');

  requests.length = 0;
  const second = await run('consultorio', { offset: 1, limit: 10 });
  expect(second.groups.flatMap((group) => group.paths)).toEqual(expect.arrayContaining(['/pediatria', '/horarios']));
  expect(second.nextOffset).toBeNull();
  expect(requests).not.toContain('GET /');
  expect(requests).not.toContain('GET /baja');
  expect(second.groups.find((group) => group.paths.includes('/horarios'))!.endpoints[0]).toMatchObject({
    path: '/api/horarios',
    status: 200,
  });
});
