/** Trabajo de punta a punta en un contenedor con contenido previo: reutilizar, no tocar lo ajeno, adoptar y registrar pendientes. */
import { existsSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/stape/gateway.js', async () => (await import('./helpers/fake-gtm.js')).gatewayMock());

import { sessions } from '../src/browser/sessions.js';
import type { QASpec } from '../src/gtm/types.js';
import { AGENT_FOLDER_NAME, listAgentManagedEntities } from '../src/gtm/attribution.js';
import { clearActiveWorkspaceIfMatches, getProperty } from '../src/gtm/client.js';
import { resolveDiscoveryScreenshot } from '../src/gtm/discovery-screenshot.js';
import {
  getMostRecentPendingItemForEntity,
  getPendingItem,
  listPendingItemsForWorkspace,
} from '../src/gtm/pending-items.js';
import {
  gtm_adopt_entity,
  gtm_create_isolated_workspace,
  gtm_create_tag,
  gtm_delete_tag,
  gtm_delete_trigger,
  gtm_delete_variable,
  gtm_find_entity_by_name,
  gtm_get_or_create_active_workspace,
  gtm_list_workspace_elements,
  readWorkspaceElement,
  gtm_pause_tag,
  gtm_register_pending_item,
  gtm_scan_existing_container,
  gtm_unpause_tag,
  gtm_update_tag,
  gtm_update_trigger,
} from '../src/mcp/tools/gtm.tools.js';
import { fakeGtm, registerTestProperty, type FakeContainer } from './helpers/fake-gtm.js';

import { addEvent } from './helpers/release.js';

const ALIAS = 'sitio';
let container: FakeContainer;
let ws: string;

beforeEach(async () => {
  fakeGtm.reset();
  container = await registerTestProperty(ALIAS);
  ws = container.workspace().workspaceId;
});

describe('contenido que ya existía', () => {
  it('explorar el contenedor cuenta lo que hay sin cambiarlo ni registrarlo', async () => {
    container.addTag({ name: 'De otro equipo', type: 'html' });
    container.addTrigger({ name: 'Clic', type: 'click' });
    container.addVariable({ name: 'Monto', type: 'v' });
    const before = structuredClone(container.workspace());

    expect(await gtm_scan_existing_container(ALIAS)).toEqual({ existingEntityCount: 3 });
    const elements = await gtm_list_workspace_elements(ALIAS, ws);
    expect(elements.map(({ type, name, managed }) => [type, name, managed])).toEqual([
      ['tag', 'De otro equipo', false],
      ['trigger', 'Clic', false],
      ['variable', 'Monto', false],
    ]);
    const only = (filter: Parameters<typeof gtm_list_workspace_elements>[2]) =>
      gtm_list_workspace_elements(ALIAS, ws, filter).then((rows) => rows.map((row) => row.name));
    expect(await only({ type: 'trigger' })).toEqual(['Clic']);
    expect(await only({ search: 'EQUIPO html' })).toEqual(['De otro equipo']);
    expect(await readWorkspaceElement(ALIAS, ws, 'tag', elements[0]!.id)).toMatchObject({ name: 'De otro equipo' });
    expect(container.workspace()).toEqual(before);
    expect(fakeGtm.writes()).toEqual([]);
    expect(await listAgentManagedEntities(ALIAS)).toEqual([]);
  });

  it('busca por nombre antes de crear: ignora el prefijo antiguo y las mayúsculas, y no elige si hay dos', async () => {
    const tag = container.addTag({ name: '[Agent] GA4 - Compra', type: 'gaawe' });
    expect((await gtm_find_entity_by_name(ALIAS, ws, 'tag', 'ga4 - compra')).exactMatch?.entityId).toBe(tag.tagId);

    container.addTag({ name: 'GA4 - Compra', type: 'gaawe' });
    const { exactMatch, similarMatches } = await gtm_find_entity_by_name(ALIAS, ws, 'tag', 'GA4 - Compra');
    expect(exactMatch).toBeNull();
    expect(similarMatches).toHaveLength(2);
    expect((await gtm_find_entity_by_name(ALIAS, ws, 'trigger', 'GA4 - Compra')).exactMatch).toBeNull();
  });

  it('crear un tag lo guarda en la carpeta del agente y deja igual los demás', async () => {
    const other = structuredClone(container.addTag({ name: 'De otro equipo', type: 'html' }));
    const created = await gtm_create_tag(ALIAS, ws, { name: 'GA4 - compra', type: 'gaawe' });

    const folder = container.workspace().folder.find((item) => item.name === AGENT_FOLDER_NAME)!;
    expect(container.findTag('GA4 - compra')).toMatchObject({
      tagId: created.entityId,
      parentFolderId: folder.folderId,
    });
    expect(container.findTag('De otro equipo')).toEqual(other);
    expect(await listAgentManagedEntities(ALIAS)).toEqual([{ gtmEntityId: created.entityId, entityType: 'tag' }]);
  });

  it('adoptar la mueve a la carpeta y la registra sin cambiar su nombre ni su configuración', async () => {
    const tag = container.addTag({
      name: 'Creada a mano',
      type: 'html',
      notes: 'nota',
      firingTriggerId: ['5'],
      parameter: [{ type: 'template', key: 'html', value: '<b>x</b>' }],
    });
    await gtm_adopt_entity(ALIAS, ws, 'tag', tag.tagId!);
    const folder = container.workspace().folder.find((item) => item.name === AGENT_FOLDER_NAME)!;
    expect(container.findTag('Creada a mano')).toMatchObject({
      tagId: tag.tagId,
      notes: 'nota',
      firingTriggerId: ['5'],
      parameter: tag.parameter,
      parentFolderId: folder.folderId,
    });
    expect(await listAgentManagedEntities(ALIAS)).toEqual([{ gtmEntityId: tag.tagId, entityType: 'tag' }]);
  });

  it('un trigger en uso no se borra', async () => {
    const trigger = container.addTrigger({ name: 'Clic', type: 'click' });
    container.addTag({ name: 'Usa el clic', type: 'html', firingTriggerId: [trigger.triggerId!] });
    await gtm_adopt_entity(ALIAS, ws, 'trigger', trigger.triggerId!);
    await expect(gtm_delete_trigger(ALIAS, ws, trigger.triggerId!)).rejects.toThrow(/Usa el clic/);
    expect(container.workspace().trigger).toHaveLength(1);
  });

  it('nada ajeno se edita, pausa ni borra sin incorporarlo antes', async () => {
    const tagId = container.addTag({ name: 'De otro equipo', type: 'gaawe' }).tagId!;
    const triggerId = container.addTrigger({ name: 'Clic', type: 'click' }).triggerId!;
    const variableId = container.addVariable({ name: 'Monto', type: 'v' }).variableId!;
    const before = structuredClone(container.workspace());
    for (const attempt of [
      () => gtm_update_tag(ALIAS, ws, tagId, { name: 'x' }),
      () => gtm_pause_tag(ALIAS, ws, tagId, 'x'),
      () => gtm_unpause_tag(ALIAS, ws, tagId),
      () => gtm_update_trigger(ALIAS, ws, triggerId, { name: 'x' }),
      () => gtm_delete_tag(ALIAS, ws, tagId),
      () => gtm_delete_trigger(ALIAS, ws, triggerId),
      () => gtm_delete_variable(ALIAS, ws, variableId),
    ])
      await expect(attempt()).rejects.toThrow(/gtm_adopt_entity/);
    expect(container.workspace()).toEqual(before);
    await gtm_adopt_entity(ALIAS, ws, 'tag', tagId);
    await gtm_update_tag(ALIAS, ws, tagId, { name: 'Ya incorporado' });
    expect(container.findTag('Ya incorporado')?.tagId).toBe(tagId);
  });
});

describe('workspace acumulado y aislado', () => {
  it('el activo se reutiliza; sin uno activo toma el existente y lo guarda, sin crear otro', async () => {
    expect(await gtm_get_or_create_active_workspace(ALIAS)).toEqual({ workspaceId: ws });
    await clearActiveWorkspaceIfMatches(ALIAS, ws);
    expect(await gtm_get_or_create_active_workspace(ALIAS)).toEqual({ workspaceId: ws });
    expect((await getProperty(ALIAS)).activeWorkspaceId).toBe(ws);
    expect(fakeGtm.writes()).toEqual([]);
  });

  it('si GTM borró el activo, toma el que dejó y le pasa los pendientes', async () => {
    const { itemId } = await addEvent(container, 'compra');
    // Una versión creada desde la web de GTM.
    container.createVersion(ws, 'desde la web');
    const { workspaceId } = await gtm_get_or_create_active_workspace(ALIAS);
    expect(workspaceId).toBe(container.workspace().workspaceId);
    expect(workspaceId).not.toBe(ws);
    expect((await getProperty(ALIAS)).activeWorkspaceId).toBe(workspaceId);
    expect((await getPendingItem(itemId)).workspaceId).toBe(workspaceId);
  });

  it('el aislado es nuevo, no cambia el activo y sus cambios no aparecen en el acumulado', async () => {
    const { workspaceId } = await gtm_create_isolated_workspace(ALIAS, 'Cambio urgente', 'pedido de hoy');
    expect(workspaceId).not.toBe(ws);
    expect((await getProperty(ALIAS)).activeWorkspaceId).toBe(ws);
    await gtm_create_tag(ALIAS, workspaceId, { name: 'Solo aquí', type: 'gaawe' });
    expect(container.findTag('Solo aquí', workspaceId)).toBeDefined();
    expect(container.findTag('Solo aquí', ws)).toBeUndefined();
  });
});

describe('gtm_register_pending_item', () => {
  const spec = (expectedEvent: string): QASpec => ({
    baseUrl: 'https://sitio.test',
    interactions: [],
    expectedEvent,
    platformExpectations: [{ platform: 'ga4', event: expectedEvent }],
  });
  const saved = async (tagId: string) => (await getMostRecentPendingItemForEntity(ALIAS, tagId))?.qaSpec?.expectedEvent;

  it('un tag queda con la prueba que llega, también si ya tenía otra', async () => {
    const tag = container.addTag({ name: 'Compra', type: 'gaawe' });
    const entity = { entityType: 'tag' as const, entityId: tag.tagId!, entityName: 'Compra' };
    expect(await gtm_register_pending_item(ALIAS, ws, entity, spec('compra_v1'))).toEqual({ registered: 1 });
    expect(await gtm_register_pending_item(ALIAS, ws, entity, spec('compra_v2'))).toEqual({ registered: 1 });
    expect(await saved(tag.tagId!)).toBe('compra_v2');
    expect(await listPendingItemsForWorkspace(ALIAS, ws)).toHaveLength(1);
  });

  it('un trigger compartido registra todos sus tags y conserva la prueba de cada uno', async () => {
    const trigger = container.addTrigger({ name: 'Clic', type: 'click' });
    const [a, b, other] = ['A', 'B', 'Sin relación'].map((name, index) =>
      container.addTag({ name, type: 'gaawe', firingTriggerId: [index < 2 ? trigger.triggerId! : '999'] })
    );
    await gtm_register_pending_item(
      ALIAS,
      ws,
      { entityType: 'tag', entityId: a!.tagId!, entityName: 'A' },
      spec('evento_a')
    );

    const entity = { entityType: 'trigger' as const, entityId: trigger.triggerId!, entityName: 'Clic' };
    expect(await gtm_register_pending_item(ALIAS, ws, entity, spec('provista'))).toEqual({ registered: 2 });
    expect(await saved(a!.tagId!)).toBe('evento_a');
    expect(await saved(b!.tagId!)).toBe('provista');
    expect(await saved(other!.tagId!)).toBeUndefined();
  });

  it('una variable compartida también conserva la prueba de su tag', async () => {
    const variable = container.addVariable({ name: 'Monto', type: 'v' });
    const tag = container.addTag({
      name: 'Compra',
      type: 'gaawe',
      parameter: [{ type: 'template', key: 'value', value: '{{Monto}}' }],
    });
    await gtm_register_pending_item(
      ALIAS,
      ws,
      { entityType: 'tag', entityId: tag.tagId!, entityName: 'Compra' },
      spec('compra')
    );
    const entity = { entityType: 'variable' as const, entityId: variable.variableId!, entityName: 'Monto' };
    expect(await gtm_register_pending_item(ALIAS, ws, entity, spec('otra'))).toEqual({ registered: 1 });
    expect(await saved(tag.tagId!)).toBe('compra');
  });

  it('rechaza una prueba que pasaría sin que el tag envíe nada', async () => {
    const event = {
      entityType: 'tag' as const,
      entityId: container.addTag({ name: 'Compra', type: 'gaawe' }).tagId!,
      entityName: 'Compra',
    };
    const html = { ...event, entityId: container.addTag({ name: 'Código', type: 'html' }).tagId! };
    const base = { baseUrl: 'https://sitio.test', interactions: [] };
    for (const weak of [
      { ...base, expectedEvent: 'compra' },
      { ...base, expectedEvent: 'gtm.js', networkMatch: ['google-analytics.com'] },
      { ...base, expectedEvent: 'gtm.js', networkMatchAll: ['http'] },
      { ...base, expectedEvent: '', platformExpectations: [{ platform: 'ga4' as const }] },
    ])
      await expect(gtm_register_pending_item(ALIAS, ws, event, weak)).rejects.toThrow(/no demuestra/);
    await expect(gtm_register_pending_item(ALIAS, ws, html, { ...base, expectedEvent: 'gtm.js' })).rejects.toThrow(
      /gtm\.…/
    );
    expect(await listPendingItemsForWorkspace(ALIAS, ws)).toEqual([]);
  });

  it('un trigger que ningún tag usa no registra nada', async () => {
    const trigger = container.addTrigger({ name: 'Suelto', type: 'click' });
    const entity = { entityType: 'trigger' as const, entityId: trigger.triggerId!, entityName: 'Suelto' };
    expect(await gtm_register_pending_item(ALIAS, ws, entity, spec('x'))).toEqual({ registered: 0 });
    expect(await listPendingItemsForWorkspace(ALIAS, ws)).toEqual([]);
  });
});

describe('captura del descubrimiento', () => {
  it('sin sesión, o con una vencida o sin foto, no hay captura y no falla', async () => {
    expect(await resolveDiscoveryScreenshot()).toBeNull();
    expect(await resolveDiscoveryScreenshot('sesion-inexistente')).toBeNull();
    sessions.set('sin-foto', {} as never);
    expect(await resolveDiscoveryScreenshot('sin-foto')).toBeNull();
    sessions.delete('sin-foto');
  });

  it('con foto la guarda en un archivo y la deja en el pendiente', async () => {
    sessions.set('con-foto', { discoveryScreenshot: 'YmFzZTY0' } as never);
    const tag = container.addTag({ name: 'Compra', type: 'gaawe' });
    const entity = { entityType: 'tag' as const, entityId: tag.tagId!, entityName: 'Compra' };
    await gtm_register_pending_item(
      ALIAS,
      ws,
      entity,
      { baseUrl: 'https://sitio.test', interactions: [], expectedEvent: 'compra', networkMatchAll: ['en=compra'] },
      undefined,
      'con-foto'
    );
    sessions.delete('con-foto');
    const shot = (await getMostRecentPendingItemForEntity(ALIAS, tag.tagId!))?.discoveryScreenshot;
    expect(shot && existsSync(shot.file)).toBe(true);
  });
});
