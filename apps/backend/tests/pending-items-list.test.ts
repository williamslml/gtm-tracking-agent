/**
 * listPendingItemsForWorkspace / getMostRecentPendingItemForEntity — usadas
 * por el Panel de pendientes (③) y por la evidencia de QA del catálogo
 * (src/catalog/reconcile.ts). El resto de pending-items.ts ya se prueba en
 * tests/pending-items.test.ts.
 */
import { describe, it, expect } from 'vitest';
import {
  getMostRecentPendingItemForEntity,
  listMostRecentPendingItemsForEntities,
  listPendingItemsForWorkspace,
  reassignPendingItemsWorkspace,
  registerPendingItem,
} from '../src/gtm/pending-items.js';

const qaSpec = { baseUrl: 'https://ejemplo.com', interactions: [], expectedEvent: 'generate_lead' };

describe('reassignPendingItemsWorkspace', () => {
  it('reapunta los items de una workspace borrada a la nueva que crea GTM al versionar', async () => {
    // `create_version` de GTM borra la workspace: los items quedaban filtrando
    // por un id inexistente y el Panel de Pendientes se veía vacío.
    const alias = `reassign-${Math.random()}`;
    await registerPendingItem(alias, 'ws-vieja', { entityType: 'tag', entityId: 't1', entityName: '[Agent] x' }, qaSpec);
    await registerPendingItem(alias, 'ws-otra', { entityType: 'tag', entityId: 't2', entityName: '[Agent] y' }, qaSpec);

    const moved = await reassignPendingItemsWorkspace(alias, 'ws-vieja', 'ws-nueva');

    expect(moved).toBe(1);
    expect(await listPendingItemsForWorkspace('ws-nueva')).toHaveLength(1);
    expect(await listPendingItemsForWorkspace('ws-otra')).toHaveLength(1);
  });
});

describe('listPendingItemsForWorkspace', () => {
  it('devuelve solo los items del workspace pedido', async () => {
    const workspaceId = `ws-${Math.random()}`;
    await registerPendingItem(
      'demo',
      workspaceId,
      { entityType: 'tag', entityId: 't1', entityName: '[Agent] GA4' },
      qaSpec
    );
    await registerPendingItem(
      'demo',
      workspaceId,
      { entityType: 'trigger', entityId: 'tr1', entityName: '[Agent] Click' },
      qaSpec
    );
    await registerPendingItem(
      'demo',
      'otro-workspace',
      { entityType: 'tag', entityId: 't2', entityName: '[Agent] otro' },
      qaSpec
    );

    const items = await listPendingItemsForWorkspace(workspaceId);

    expect(items).toHaveLength(2);
    expect(items.every((i) => i.workspaceId === workspaceId)).toBe(true);
  });

  it('devuelve un array vacío si no hay nada pendiente en ese workspace', async () => {
    expect(await listPendingItemsForWorkspace('workspace-sin-items')).toEqual([]);
  });

  it('permite acotar por propiedad cuando dos contenedores comparten el mismo workspace id', async () => {
    const workspaceId = `ws-compartido-${Math.random()}`;
    await registerPendingItem('propiedad-a', workspaceId, { entityType: 'tag', entityId: 'a', entityName: 'A' }, qaSpec);
    await registerPendingItem('propiedad-b', workspaceId, { entityType: 'tag', entityId: 'b', entityName: 'B' }, qaSpec);

    const items = await listPendingItemsForWorkspace('propiedad-a', workspaceId);

    expect(items.map((item) => item.entityId)).toEqual(['a']);
  });

  it('devuelve solo el pending más reciente de una entidad', async () => {
    const workspaceId = `ws-duplicado-${Math.random()}`;
    const entityId = `tag-duplicado-${Math.random()}`;
    await registerPendingItem('propiedad-a', workspaceId, { entityType: 'tag', entityId, entityName: 'viejo' }, qaSpec);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const { id: latestId } = await registerPendingItem(
      'propiedad-a',
      workspaceId,
      { entityType: 'tag', entityId, entityName: 'nuevo' },
      qaSpec
    );

    const items = await listPendingItemsForWorkspace('propiedad-a', workspaceId);

    expect(items).toHaveLength(1);
    expect(items[0].id).toBe(latestId);
  });
});

describe('getMostRecentPendingItemForEntity', () => {
  it('devuelve null si la entidad nunca se registró', async () => {
    expect(await getMostRecentPendingItemForEntity('demo', 'entidad-inexistente')).toBeNull();
  });

  it('devuelve el intento más reciente si se pidió más de una vez (ej. en otro workspace)', async () => {
    // requestedAt se guarda con precisión de segundo (integer timestamp de
    // SQLite/Drizzle) — hay que cruzar un segundo entero para que el orden
    // sea determinístico, un sleep de milisegundos no alcanza.
    const entityId = `tag-${Math.random()}`;
    const { id: primero } = await registerPendingItem(
      'demo',
      'ws-1',
      { entityType: 'tag', entityId, entityName: 'v1' },
      qaSpec
    );
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const { id: segundo } = await registerPendingItem(
      'demo',
      'ws-2',
      { entityType: 'tag', entityId, entityName: 'v2' },
      qaSpec
    );

    const result = await getMostRecentPendingItemForEntity('demo', entityId);

    expect(result?.id).toBe(segundo);
    expect(result?.id).not.toBe(primero);
  });

  it('resuelve todos los tags pedidos en un solo resultado por entidad', async () => {
    const suffix = Math.random();
    await registerPendingItem('demo', `ws-${suffix}`, { entityType: 'tag', entityId: `tag-a-${suffix}`, entityName: 'A' }, qaSpec);
    await registerPendingItem('demo', `ws-${suffix}`, { entityType: 'tag', entityId: `tag-b-${suffix}`, entityName: 'B' }, qaSpec);

    const result = await listMostRecentPendingItemsForEntities('demo', [`tag-a-${suffix}`, `tag-b-${suffix}`]);

    expect([...result.keys()].sort()).toEqual([`tag-a-${suffix}`, `tag-b-${suffix}`].sort());
  });
});
