/** Inventario de rutas de un foro: plantillas repetidas y resultados largos. Con navegador real. */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

const HOSTS = vi.hoisted(() => new Set(['public.test', 'otro.test']));
vi.mock('../src/lib/ssrf-guard.js', async (importOriginal) => {
  const { guardWithLocalHosts } = await import('./helpers/browser.js');
  return guardWithLocalHosts(await importOriginal<typeof import('../src/lib/ssrf-guard.js')>(), HOSTS);
});

import { MAX_ROUTES } from '../src/browser/route-inventory.js';
import { dataPath } from '../src/lib/data-dir.js';
import { writeTextAtomic } from '../src/store/atomic-file.js';
import type { LocalServer } from './helpers/browser.js';
import { page, register, requests, run, serve, shared } from './helpers/route-inventory.js';

/** Un foro: la misma plantilla en muchas fichas, con cabecera y pie comunes. */
const chrome = (body: string) =>
  page(
    `<nav><a href="/foro">Inicio</a> <a href="/foro/acerca">Acerca</a></nav>${body}<footer><a href="/foro/contacto">Contacto</a></footer>`
  );
const card = (id: number, extra = '<button>Votar</button>') =>
  chrome(`<h1>Pregunta sobre el tema ${id}</h1>${extra}<a href="/foro/pregunta/${id + 1}">Ver la ${id + 1}</a>`);
const FORUM: Record<string, string> = {
  '/foro': chrome('<h1>Foro</h1><a href="/foro/pregunta/1">Empezar</a>'),
  '/foro/acerca': chrome('<h1>Acerca</h1>'),
  '/foro/contacto': chrome('<h1>Contacto</h1>'),
  '/foro/pregunta/1': card(1),
  '/foro/pregunta/2': card(2),
  '/foro/pregunta/3': card(3),
  '/foro/pregunta/4': card(4, '<button>Reportar</button>'),
  '/foro/pregunta/5': card(
    5,
    '<form action="/api/responder" method="post"><input name="texto"><button>Votar</button></form>'
  ),
};

let forum: LocalServer;
beforeAll(async () => {
  forum = await serve(FORUM);
});
beforeEach(() => {
  requests.length = 0;
});
afterAll(async () => {
  await shared.close();
  forum.close();
});

it('agrupa las fichas de una plantilla, separa las que ofrecen otra cosa y no repite lo común', async () => {
  await register('foro', `http://public.test:${forum.port}/foro`);
  const result = await run('foro', { limit: 25 });
  const cards = result.groups.filter((group) => group.template === '/foro/pregunta/:id');
  // Tres iguales, una con otro botón y una con un formulario.
  expect(cards.map((group) => group.count).sort()).toEqual([1, 1, 3]);
  const same = cards.find((group) => group.count === 3)!;
  expect(same.elements.find((element) => element.label === 'Votar')!.onlyIn).toBeUndefined();
  expect(same.elements.find((element) => element.label === 'Ver la 3')!.onlyIn).toEqual(['/foro/pregunta/:id']);
  expect(result.common.elements.map((element) => element.label)).toEqual(
    expect.arrayContaining(['Inicio', 'Acerca', 'Contacto'])
  );
  expect(result.groups.flatMap((group) => group.elements.map((element) => element.label))).not.toContain('Contacto');
});

it('si el resultado no cabe, entrega menos rutas y sigue desde ahí', async () => {
  await register('foro', `http://public.test:${forum.port}/foro`);
  const route = (index: number) => ({
    path: `/foro/seccion-${index}`,
    template: `/foro/seccion-${index}`,
    viewports: ['desktop'],
    consent: ['accept'],
    elements: Array.from({ length: 80 }, (_, item) => ({
      kind: 'link',
      label: `Enlace ${item} de la sección ${index}`,
      selector: `a.enlace-${index}-${item}`,
      viewports: ['desktop'],
      consent: ['accept'],
    })),
    endpoints: [],
    notPressed: [],
    dataLayerEvents: [],
    storageKeys: [],
  });
  const done = Array.from({ length: 25 }, (_, index) => ({
    route: route(index),
    structure: 'H1',
    texts: String(index),
    parent: '/foro/',
  }));
  const state = {
    key: JSON.stringify([`http://public.test:${forum.port}/foro`, null]),
    pending: [],
    known: [],
    done,
    skipped: [],
    needsSession: [],
    notReviewed: [],
  };
  writeTextAtomic(dataPath('inventory', 'foro.json'), JSON.stringify(state));
  const seen: string[] = [];
  for (let offset: number | null = 0; offset !== null;) {
    const result = await run('foro', { offset, limit: 25 });
    expect(JSON.stringify(result).length).toBeLessThan(60_000);
    seen.push(...result.groups.flatMap((group) => group.paths));
    offset = result.nextOffset;
  }
  expect(seen).toEqual(done.map((item) => item.route.path));
});

it('dice cuántas rutas quedaron fuera por el tope y de cuándo es el recorrido', async () => {
  await register('foro', `http://public.test:${forum.port}/foro`);
  const file = dataPath('inventory', 'foro.json');
  const known = Array.from({ length: MAX_ROUTES }, (_, index) => `/foro/vista-${index}`);
  const key = JSON.stringify([`http://public.test:${forum.port}/foro`, null]);
  const saved = { key, pending: ['/foro'], known, done: [], skipped: [], needsSession: [], notReviewed: [] };
  // Un avance guardado antes de anotar la fecha sigue sirviendo.
  writeTextAtomic(file, JSON.stringify(saved));
  const old = await run('foro');
  expect(old.inventoriedAt).toBeUndefined();
  // Los tres enlaces de la portada: Acerca, Contacto y la primera pregunta. La portada tampoco estaba.
  expect(old.notReviewed).toEqual([expect.stringMatching(/Quedaron fuera 4 rutas por el tope de 150/)]);

  const fresh = await run('foro', { restart: true, limit: 1 });
  expect(Date.now() - Date.parse(fresh.inventoriedAt!)).toBeLessThan(10 * 60_000);
  expect(fresh.notReviewed).toEqual([]);
});
