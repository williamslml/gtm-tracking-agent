/**
 * Objeto con la forma de la API de Tag Manager de `googleapis` que habla con
 * Stape. Así `GtmClient` conserva su lógica y sus errores sin cambios.
 * Los métodos que Stape no cubre, o que la lista permitida niega, fallan.
 */
import type { tagmanager_v2 } from 'googleapis';
import { AppError, type AppErrorCode } from '../lib/errors.js';
import { createVersionCache, type VersionCache } from './version-cache.js';
import { callStape, type StapeCall } from './gateway.js';
import type { StapePath } from './policy.js';

const MAX_PAGES = 200;
/** Máximo de elementos por página que admite Stape. */
const PAGE_SIZE = 20;

type Args = Record<string, unknown>;
type Row = Record<string, unknown>;

const ID_KEYS: Record<string, string> = {
  accounts: 'accountId',
  containers: 'containerId',
  workspaces: 'workspaceId',
  tags: 'tagId',
  triggers: 'triggerId',
  variables: 'variableId',
  folders: 'folderId',
  templates: 'templateId',
  versions: 'containerVersionId',
  environments: 'environmentId',
};

/** Campos que identifican la entidad o que asigna Google: no forman parte de la configuración. */
const SERVER_FIELDS = new Set([
  'path',
  'accountId',
  'containerId',
  'workspaceId',
  'tagId',
  'triggerId',
  'variableId',
  'folderId',
  'templateId',
  'fingerprint',
  'tagManagerUrl',
]);

/** Tipos de contenido de una versión y su total en el resumen. */
const VERSION_PARTS: ReadonlyArray<[string, string]> = [
  ['tag', 'tagCount'],
  ['trigger', 'triggerCount'],
  ['variable', 'variableCount'],
  ['folder', 'folderCount'],
  ['builtInVariable', 'builtInVariableCount'],
  ['zone', 'zoneCount'],
  ['customTemplate', 'customTemplateCount'],
  ['client', 'clientCount'],
  ['gtagConfig', 'gtagConfigCount'],
  ['transformation', 'transformationCount'],
];

const STATUS: Partial<Record<AppErrorCode, number>> = {
  GTM_NOT_FOUND: 404,
  GTM_PERMISSION_DENIED: 403,
  GTM_CONFLICT: 409,
};

/** Lo demás se pide como lectura: si no lo fuera, la lista permitida lo rechaza. */
const WRITES: ReadonlySet<string> = new Set([
  'create',
  'update',
  'remove',
  'revert',
  'sync',
  'createVersion',
  'resolveConflict',
  'moveEntitiesToFolder',
  'importFromGallery',
]);

function idsOf(resource: string): Args {
  const parts = resource.split('/');
  const ids: Args = {};
  for (let index = 0; index + 1 < parts.length; index += 2) {
    const key = ID_KEYS[parts[index]];
    if (!key || !/^(0|[1-9][0-9]*)$/.test(parts[index + 1]))
      throw new AppError('VALIDATION_ERROR', `Ruta de Tag Manager no válida: ${resource}`);
    ids[key] = parts[index + 1];
  }
  return ids;
}

const configOf = (body: object | undefined): Row =>
  Object.fromEntries(Object.entries(body ?? {}).filter(([key]) => !SERVER_FIELDS.has(key)));

const rows = (value: unknown): Row[] => (Array.isArray(value) ? (value as Row[]) : []);
const hasNext = (value: unknown): boolean => (value as { hasNextPage?: unknown } | undefined)?.hasNextPage === true;
const incomplete = () =>
  new AppError('GTM_API_ERROR', 'No se pudo leer la lista completa de GTM. Inténtalo nuevamente.');

/** Una respuesta que no se entiende no es una lista vacía: con ella, algo en uso parecería sin usar. */
function listed(result: Row | null, value: unknown): Row[] {
  const isEmpty =
    value == null &&
    typeof result === 'object' &&
    result !== null &&
    (Object.keys(result).length === 0 || 'pagination' in result);
  if (!Array.isArray(value) && !isEmpty) throw incomplete();
  return rows(value);
}

/** Un caché por origen de llamadas, para que cada prueba quede aislada. */
const versionCaches = new WeakMap<StapeCall, VersionCache>();

function versionCacheFor(call: StapeCall): VersionCache {
  let cache = versionCaches.get(call);
  if (!cache) {
    cache = createVersionCache(call === callStape);
    versionCaches.set(call, cache);
  }
  return cache;
}

export function createStapeTagmanager(
  path: StapePath = 'agent',
  call: StapeCall = callStape
): tagmanager_v2.Tagmanager {
  /**
   * Stape separa cada herramienta en lectura y escritura. Lo que respondió Google lleva `status`, como en
   * `googleapis`, para que se clasifique igual. Lo demás (sin conexión, cuota agotada) ya explica la salida.
   */
  async function run(tool: string, args: Args): Promise<Row> {
    try {
      return (await call(path, 'gtm', `${tool}_${WRITES.has(String(args.action)) ? 'write' : 'read'}`, args)) as Row;
    } catch (error) {
      if (!(error instanceof AppError) || error.code === 'GTM_QUOTA_EXCEEDED' || typeof error.cause !== 'string')
        throw error;
      const status = STATUS[error.code];
      throw Object.assign(new Error(error.cause), status ? { status, code: status } : {});
    }
  }

  const data = <T>(value: unknown) => ({ data: value as T });

  /** Reúne todas las páginas. Si no puede terminar, falla en vez de devolver una parte. */
  async function listAll(tool: string, args: Args, key: string, pageSize: number): Promise<Row[]> {
    const items: Row[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const result = await run(tool, { ...args, action: 'list', page, itemsPerPage: pageSize });
      items.push(...listed(result, result?.data ?? result?.[key]));
      if (!hasNext(result.pagination)) return items;
    }
    throw incomplete();
  }

  const versionPage = (args: Args, action: 'get' | 'live', part: string, page: number) =>
    run('gtm_version', { ...args, action, resourceType: part, page, itemsPerPage: 20, includeSummary: true });

  /**
   * Todas las páginas de un tipo; `first` es la primera, si ya se pidió.
   * `expected` (el total del resumen de la versión) permite pedir las páginas
   * restantes a la vez: el gateway acota cuántas salen en paralelo. Si la última
   * página aún promete más, el total no cuadra y se falla, nunca se devuelve una parte.
   */
  async function versionPart(
    args: Args,
    action: 'get' | 'live',
    part: string,
    first?: Row,
    expected?: number
  ): Promise<Row[]> {
    if (expected !== undefined) {
      const pages = Math.max(1, Math.ceil(expected / PAGE_SIZE));
      if (pages > MAX_PAGES) throw incomplete();
      const all = await Promise.all(
        Array.from({ length: pages }, async (_, index) =>
          index === 0 && first ? first : versionPage(args, action, part, index + 1)
        )
      );
      if (hasNext(all[all.length - 1][`${part}Pagination`])) throw incomplete();
      return all.flatMap((page) => rows(page[part]));
    }
    const items: Row[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const result = page === 1 && first ? first : await versionPage(args, action, part, page);
      items.push(...rows(result[part]));
      if (!hasNext(result[`${part}Pagination`])) return items;
    }
    throw incomplete();
  }

  /** Stape entrega la versión por tipos y por páginas: se arma completa y se compara con su resumen. */
  async function fullVersion(args: Args, action: 'get' | 'live'): Promise<Row> {
    const first = await versionPage(args, action, 'tag', 1);
    const header = first?.version as Row | undefined;
    const summary = first?.summary as Record<string, number> | undefined;
    if (!header || !summary) throw incomplete();
    // La persona confirma lo que se lee aquí: tiene que ser la versión que se pidió.
    if (args.containerVersionId && String(header.containerVersionId) !== args.containerVersionId) throw incomplete();
    // La primera consulta ya dice qué versión es: si está guardada, no se lee el resto.
    const fingerprint = typeof header.fingerprint === 'string' ? header.fingerprint : null;
    const key = [args.accountId, args.containerId, header.containerVersionId].join('/');
    const cache = versionCacheFor(call);
    const cached = fingerprint ? await cache.read(key, fingerprint) : null;
    if (cached) return cached;
    // Una versión publicada puede cambiar entre páginas: se fija la primera que respondió.
    const fixed = action === 'live' ? { ...args, containerVersionId: header.containerVersionId } : args;
    const version: Row = { ...header };
    // Todos los tipos y todas sus páginas se piden a la vez; los totales salen del resumen.
    const parts = await Promise.all(
      VERSION_PARTS.map(async ([part, count]) => {
        const expected = Number(summary[count] ?? 0);
        const items =
          part === 'tag'
            ? await versionPart(fixed, action === 'live' ? 'get' : action, 'tag', first, expected || undefined)
            : expected
              ? await versionPart(fixed, 'get', part, undefined, expected)
              : [];
        if (items.length !== expected) throw incomplete();
        return [part, items] as const;
      })
    );
    for (const [part, items] of parts) if (items.length) version[part] = items;
    if (fingerprint) await cache.write(key, fingerprint, version);
    return version;
  }

  function entities(tool: 'gtm_tag' | 'gtm_trigger' | 'gtm_variable', key: 'tag' | 'trigger' | 'variable') {
    // Estas listas pueden venir de caché: se pide la copia al día.
    const listArgs = (parent: string) => ({ ...idsOf(parent), fresh: true });
    return {
      list: async ({ parent }: { parent: string }) => data({ [key]: await listAll(tool, listArgs(parent), key, 20) }),
      get: async ({ path: target }: { path: string }) => data(await run(tool, { ...idsOf(target), action: 'get' })),
      create: async ({ parent, requestBody }: { parent: string; requestBody?: object }) =>
        data(await run(tool, { ...idsOf(parent), action: 'create', createOrUpdateConfig: configOf(requestBody) })),
      update: async ({ path: target, requestBody }: { path: string; requestBody?: { fingerprint?: string | null } }) =>
        data(
          await run(tool, {
            ...idsOf(target),
            action: 'update',
            createOrUpdateConfig: configOf(requestBody),
            fingerprint: requestBody?.fingerprint,
          })
        ),
      delete: async ({ path: target }: { path: string }) =>
        data(await run(tool, { ...idsOf(target), action: 'remove' })),
      revert: async ({ path: target, fingerprint }: { path: string; fingerprint?: string }) =>
        data(await run(tool, { ...idsOf(target), action: 'revert', fingerprint })),
    };
  }

  const workspaceAction =
    (action: string) =>
    async ({ path: target }: { path: string }) =>
      data(await run('gtm_workspace', { ...idsOf(target), action }));

  const facade = {
    accounts: {
      list: async () => data({ account: await listAll('gtm_account', {}, 'account', 50) }),
      containers: {
        list: async ({ parent }: { parent: string }) =>
          data({ container: await listAll('gtm_container', idsOf(parent), 'container', 50) }),
        environments: {
          list: async ({ parent }: { parent: string }) =>
            data({ environment: await listAll('gtm_environment', idsOf(parent), 'environment', 50) }),
        },
        version_headers: {
          list: async ({ parent }: { parent: string }) =>
            data({
              containerVersionHeader: await listAll(
                'gtm_version_header',
                { ...idsOf(parent), includeDeleted: false },
                'containerVersionHeader',
                50
              ),
            }),
        },
        versions: {
          get: async ({ path: target }: { path: string }) => data(await fullVersion(idsOf(target), 'get')),
          live: async ({ parent }: { parent: string }) => data(await fullVersion(idsOf(parent), 'live')),
          delete: async ({ path: target }: { path: string }) =>
            data(await run('gtm_version', { ...idsOf(target), action: 'remove' })),
        },
        workspaces: {
          list: async ({ parent }: { parent: string }) =>
            data({ workspace: await listAll('gtm_workspace', idsOf(parent), 'workspace', 50) }),
          create: async ({ parent, requestBody }: { parent: string; requestBody?: object }) =>
            data(
              await run('gtm_workspace', {
                ...idsOf(parent),
                action: 'create',
                createOrUpdateConfig: configOf(requestBody),
              })
            ),
          delete: workspaceAction('remove'),
          getStatus: workspaceAction('getStatus'),
          sync: workspaceAction('sync'),
          quick_preview: workspaceAction('quickPreview'),
          create_version: async ({
            path: target,
            requestBody,
          }: {
            path: string;
            requestBody?: { name?: string | null; notes?: string | null };
          }) =>
            data(
              await run('gtm_workspace', {
                ...idsOf(target),
                action: 'createVersion',
                createOrUpdateConfig: {
                  ...(requestBody?.name ? { name: requestBody.name } : {}),
                  ...(requestBody?.notes ? { description: requestBody.notes } : {}),
                },
              })
            ),
          resolve_conflict: async ({
            path: target,
            fingerprint,
            requestBody,
          }: {
            path: string;
            fingerprint?: string;
            requestBody?: Row;
          }) => {
            const { changeStatus, ...entity } = requestBody ?? {};
            return data(
              await run('gtm_workspace', {
                ...idsOf(target),
                action: 'resolveConflict',
                changeStatus,
                entity,
                fingerprint,
              })
            );
          },
          tags: entities('gtm_tag', 'tag'),
          triggers: entities('gtm_trigger', 'trigger'),
          variables: entities('gtm_variable', 'variable'),
          built_in_variables: {
            list: async ({ parent }: { parent: string }) =>
              data({ builtInVariable: await listAll('gtm_built_in_variable', idsOf(parent), 'builtInVariable', 50) }),
            // El MCP de Stape recibe la lista en `types` (mismo nombre que en `list`).
            create: async ({ parent, type }: { parent: string; type?: string[] }) =>
              data(await run('gtm_built_in_variable', { ...idsOf(parent), action: 'create', types: type ?? [] })),
          },
          folders: {
            list: async ({ parent }: { parent: string }) =>
              data({ folder: await listAll('gtm_folder', idsOf(parent), 'folder', 50) }),
            create: async ({ parent, requestBody }: { parent: string; requestBody?: object }) =>
              data(
                await run('gtm_folder', {
                  ...idsOf(parent),
                  action: 'create',
                  createOrUpdateConfig: configOf(requestBody),
                })
              ),
            move_entities_to_folder: async ({
              path: target,
              ...ids
            }: {
              path: string;
              tagId?: string[];
              triggerId?: string[];
              variableId?: string[];
            }) => data(await run('gtm_folder', { ...idsOf(target), ...ids, action: 'moveEntitiesToFolder' })),
          },
          templates: {
            list: async ({ parent }: { parent: string }) =>
              data({ template: await listAll('gtm_template', idsOf(parent), 'template', 20) }),
            get: async ({ path: target }: { path: string }) =>
              data(await run('gtm_template', { ...idsOf(target), action: 'get' })),
            import_from_gallery: async ({ parent, ...options }: { parent: string } & Args) =>
              data(await run('gtm_template', { ...idsOf(parent), ...options, action: 'importFromGallery' })),
          },
        },
      },
    },
  };

  return facade as unknown as tagmanager_v2.Tagmanager;
}
