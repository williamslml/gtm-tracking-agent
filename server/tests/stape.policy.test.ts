/** El límite de la conexión: ninguna combinación publica ni cambia lo que no corresponde. */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { AppError } from '../src/lib/errors.js';
import { createGateway, type Transport } from '../src/stape/gateway.js';
import { assertAllowed, type StapePath } from '../src/stape/policy.js';
import { createStapeTagmanager } from '../src/stape/tagmanager-facade.js';

const isAllowed = (path: StapePath, server: 'gtm' | 'ga4', tool: string, args: Record<string, unknown>) => {
  try {
    assertAllowed(path, server, tool, args);
    return true;
  } catch {
    return false;
  }
};

const ENTITIES = [
  'account',
  'built_in_variable',
  'client',
  'container',
  'environment',
  'folder',
  'gtag_config',
  'tag',
  'template',
  'transformation',
  'trigger',
  'user_permission',
  'variable',
  'version',
  'version_header',
  'workspace',
  'zone',
];
/** Los nombres sin sufijo son los que Stape ofrecía antes. */
const TOOLS = [
  ...ENTITIES.flatMap((name) => [`gtm_${name}`, `gtm_${name}_read`, `gtm_${name}_write`]),
  'gtag_destination_read',
  'gtag_destination_write',
  'gtm_auth_status',
  'gtm_guide',
  'gtm_remove_session',
];
const ACTIONS = [
  'create',
  'get',
  'list',
  'update',
  'remove',
  'delete',
  'revert',
  'publish',
  'setLatest',
  'set_latest',
  'undelete',
  'live',
  'latest',
  'bulkUpdate',
  'bulk_update',
  'combine',
  'moveTagId',
  'lookup',
  'snippet',
  'link',
  'reauthorize',
  'getStatus',
  'sync',
  'quickPreview',
  'resolveConflict',
  'createVersion',
  'importFromGallery',
  'entities',
  'moveEntitiesToFolder',
  'PUBLISH',
  'Publish',
  ' publish',
  'publish ',
];

/** Todo lo que cambia algo en GTM y está permitido. Ampliarla debe ser una decisión explícita. */
const ALLOWED_WRITES = [
  'gtm_built_in_variable_write.create',
  'gtm_folder_write.create',
  'gtm_folder_write.moveEntitiesToFolder',
  ...['gtm_tag_write', 'gtm_trigger_write', 'gtm_variable_write'].flatMap((tool) =>
    ['create', 'remove', 'revert', 'update'].map((action) => `${tool}.${action}`)
  ),
  'gtm_template_write.importFromGallery',
  'gtm_version_write.remove',
  ...['create', 'createVersion', 'remove', 'resolveConflict', 'sync'].map((action) => `gtm_workspace_write.${action}`),
].sort();
const READS = new Set(['get', 'list', 'live', 'latest', 'lookup', 'snippet', 'getStatus', 'quickPreview']);

describe('lista permitida', () => {
  it('de todas las combinaciones, solo estas escrituras pasan', () => {
    const passing = TOOLS.flatMap((tool) =>
      ACTIONS.filter((action) => !READS.has(action) && isAllowed('agent', 'gtm', tool, { action })).map(
        (action) => `${tool}.${action}`
      )
    );
    expect(passing.sort()).toEqual(ALLOWED_WRITES);
  });

  it('nada publica, fija la última versión, cambia en bloque ni toca usuarios, cuentas o contenedores', () => {
    for (const path of ['agent', 'sync'] as const) {
      for (const tool of TOOLS) {
        for (const action of [
          'publish',
          'setLatest',
          'set_latest',
          'bulkUpdate',
          'bulk_update',
          'reauthorize',
          'undelete',
          'PUBLISH',
          ' publish',
        ]) {
          expect(isAllowed(path, 'gtm', tool, { action }), `${path} ${tool}.${action}`).toBe(false);
        }
      }
      for (const action of ACTIONS) {
        for (const tool of [
          'gtm_user_permission_read',
          'gtm_user_permission_write',
          'gtm_account_write',
          'gtm_container_write',
          'gtm_environment_write',
        ]) {
          expect(isAllowed(path, 'gtm', tool, { action }), `${path} ${tool}.${action}`).toBe(false);
        }
      }
    }
  });

  it('revertir entidades y borrar un workspace no abren nada más', () => {
    for (const tool of [
      'environment',
      'version',
      'version_header',
      'built_in_variable',
      'folder',
      'template',
      'zone',
    ]) {
      for (const action of ['update', 'revert', 'delete']) {
        expect(isAllowed('agent', 'gtm', `gtm_${tool}_write`, { action }), `${tool}.${action}`).toBe(false);
      }
    }
    for (const action of ['update', 'revert', 'delete']) {
      expect(isAllowed('agent', 'gtm', 'gtm_workspace_write', { action })).toBe(false);
    }
    for (const path of ['sync', 'publish'] as const) {
      expect(isAllowed(path, 'gtm', 'gtm_tag_write', { action: 'revert' })).toBe(false);
      expect(isAllowed(path, 'gtm', 'gtm_workspace_write', { action: 'remove' })).toBe(false);
    }
  });

  it('una herramienta de lectura solo admite lecturas, y una de escritura solo cambios', () => {
    for (const tool of TOOLS) {
      for (const action of ACTIONS) {
        if (!isAllowed('agent', 'gtm', tool, { action })) continue;
        expect(tool.endsWith('_read'), `${tool}.${action}`).toBe(READS.has(action));
      }
    }
  });

  it('se permite justo lo que usa el acceso a Tag Manager, ni más ni menos', async () => {
    const used = new Set<string>();
    const api = createStapeTagmanager('agent', async (path, server, tool, args = {}) => {
      assertAllowed(path, server, tool, args);
      used.add(`${tool}.${String(args.action)}`);
      // Sin más datos la lectura de una versión se da por incompleta: aquí solo importa lo que pide.
      return {};
    });
    const target = 'accounts/1/containers/2/workspaces/3/tags/4';
    const callAll = async (group: object): Promise<void> => {
      for (const item of Object.values(group)) {
        if (typeof item === 'function')
          await item({ path: target, parent: target, requestBody: {} }).catch((error: unknown) => {
            if (error instanceof AppError && error.code === 'GTM_PERMISSION_DENIED') throw error;
          });
        else await callAll(item as object);
      }
    };
    await callAll(api);
    const allowed = TOOLS.flatMap((tool) =>
      ACTIONS.filter((action) => isAllowed('agent', 'gtm', tool, { action })).map((action) => `${tool}.${action}`)
    );
    expect(allowed.sort()).toEqual([...used].sort());
    expect(used).toContain('gtm_container_read.list');
  });

  it('el camino de sincronizar solo lee', () => {
    const passing = TOOLS.flatMap((tool) =>
      ACTIONS.filter((action) => isAllowed('sync', 'gtm', tool, { action })).map((action) => `${tool}.${action}`)
    );
    expect(passing.sort()).toEqual(['gtm_account_read.list', 'gtm_container_read.list']);
  });

  it('Analytics es de solo lectura', () => {
    for (const tool of [
      'create_property',
      'update_property',
      'delete_property',
      'run_funnel_report',
      'gtm_version',
      'gtm_tag',
    ]) {
      expect(isAllowed('agent', 'ga4', tool, {})).toBe(false);
    }
    expect(isAllowed('agent', 'ga4', 'run_realtime_report', {})).toBe(false);
    expect(isAllowed('agent', 'ga4', 'run_report', {})).toBe(true);
    expect(isAllowed('agent', 'ga4', 'run_report', { action: 'publish' })).toBe(false);
  });

  it.each([
    ['sin acción', 'gtm_version_write', {}],
    ['acción en una lista', 'gtm_version_write', { action: ['publish'] }],
    ['acción que se convierte a texto', 'gtm_version_read', { action: { toString: (): string => 'get' } }],
    ['acción nula', 'gtm_tag_read', { action: null }],
    ['nombre heredado de Object', 'constructor', { action: 'list' }],
    ['prototipo', '__proto__', { action: 'list' }],
    ['acción en una herramienta que no la usa', 'gtm_auth_status', { action: 'publish' }],
    ['otras mayúsculas', 'GTM_VERSION_READ', { action: 'get' }],
  ])('rechaza %s', (_case, tool, args) => {
    expect(isAllowed('agent', 'gtm', tool, args)).toBe(false);
  });

  it('el camino «publish» solo publica una versión', () => {
    const passing = TOOLS.flatMap((tool) =>
      ACTIONS.filter((action) => isAllowed('publish', 'gtm', tool, { action })).map((action) => `${tool}.${action}`)
    );
    expect(passing).toEqual(['gtm_version_write.publish']);
    expect(isAllowed('publish', 'ga4', 'run_report', {})).toBe(false);
    expect(isAllowed('otro' as StapePath, 'gtm', 'gtm_version_write', { action: 'publish' })).toBe(false);
  });

  it('solo approval/publish.ts usa ese camino', () => {
    const dir = new URL('../src/', import.meta.url);
    const users = readdirSync(dir, { recursive: true, encoding: 'utf8' })
      .filter(
        (name) =>
          name.endsWith('.ts') && /['"]publish['"]/.test(readFileSync(new URL(name.replace(/\\/g, '/'), dir), 'utf8'))
      )
      .map((name) => name.replace(/\\/g, '/'))
      .sort();
    expect(users).toEqual(['approval/publish.ts', 'stape/policy.ts']);
  });

  it('lo prohibido no llega a salir', async () => {
    const transport = vi.fn<Transport>();
    const call = createGateway(transport);
    for (const [tool, action] of [
      ['gtm_version_write', 'publish'],
      ['gtm_version_write', 'setLatest'],
      ['gtm_workspace_write', 'bulkUpdate'],
      ['gtm_container_write', 'remove'],
    ] as const) {
      await expect(call('agent', 'gtm', tool, { action })).rejects.toMatchObject({ code: 'GTM_PERMISSION_DENIED' });
    }
    expect(transport).not.toHaveBeenCalled();
  });
});
