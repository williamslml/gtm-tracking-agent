/**
 * GTM en memoria, por debajo del gateway de Stape: se conservan la lista permitida, la
 * traducción de errores, la paginación y la fachada reales. Uso en cada archivo de prueba:
 *
 *   vi.mock('../src/stape/gateway.js', async () => (await import('./helpers/fake-gtm.js')).gatewayMock());
 *   import { fakeGtm, registerTestProperty } from './helpers/fake-gtm.js';
 *   beforeEach(() => fakeGtm.reset());
 */
import { vi } from 'vitest';
import type { tagmanager_v2 } from 'googleapis';
import type { StapeCall, ToolResult, Transport } from '../../src/stape/gateway.js';

const gateway = await vi.importActual<typeof import('../../src/stape/gateway.js')>('../../src/stape/gateway.js');

export type Tag = tagmanager_v2.Schema$Tag;
export type Trigger = tagmanager_v2.Schema$Trigger;
export type Variable = tagmanager_v2.Schema$Variable;
export type Folder = tagmanager_v2.Schema$Folder;
export type Template = tagmanager_v2.Schema$CustomTemplate;
export type Version = tagmanager_v2.Schema$ContainerVersion;

type Row = Record<string, unknown>;
type Args = Record<string, unknown>;

interface Content {
  tag: Tag[];
  trigger: Trigger[];
  variable: Variable[];
  folder: Folder[];
  builtInVariable: tagmanager_v2.Schema$BuiltInVariable[];
  customTemplate: Template[];
}

export interface FakeWorkspace extends Content {
  workspaceId: string;
  name: string;
  /** Contenido con el que se compara para saber qué cambió. */
  base: Content;
  /** Conflictos que informa GTM; `resolveConflict` quita el de esa entidad. */
  conflicts: tagmanager_v2.Schema$MergeConflict[];
}

export interface FakeCall {
  tool: string;
  action: string;
  args: Args;
}

const emptyContent = (): Content => ({
  tag: [],
  trigger: [],
  variable: [],
  folder: [],
  builtInVariable: [],
  customTemplate: [],
});
const contentOf = ({ tag, trigger, variable, folder, builtInVariable, customTemplate }: Content): Content =>
  structuredClone({ tag, trigger, variable, folder, builtInVariable, customTemplate });

/** Nunca se repite entre pruebas: la lectura de versiones se guarda por huella. */
let fingerprints = 1_000;
const newFingerprint = () => String(++fingerprints);

const ENTITY_ID = { tag: 'tagId', trigger: 'triggerId', variable: 'variableId' } as const;
type EntityKind = keyof typeof ENTITY_ID;

const withoutFingerprint = (row: object) => JSON.stringify({ ...row, fingerprint: undefined });

export class FakeContainer {
  readonly workspaces: FakeWorkspace[] = [];
  versions: Version[] = [];
  /** null: nunca se publicó. */
  liveVersionId: string | null = null;
  /** GTM borra el workspace al crear una versión y deja otro nuevo. */
  rotatesWorkspace = true;
  /** `create_version` y la vista previa informan un error de compilación. */
  compilerError = false;
  environments: tagmanager_v2.Schema$Environment[] = [
    { environmentId: '1', type: 'live', name: 'Live' },
    { environmentId: '2', type: 'latest', name: 'Latest', authorizationCode: 'codigo-de-prueba' },
  ];
  private nextId = 1;
  private nextWorkspace = 1;
  private nextVersion = 1;

  constructor(
    readonly accountId: string,
    readonly containerId: string,
    readonly publicId: string,
    readonly name: string
  ) {
    this.addWorkspace('Default Workspace');
  }

  /** El workspace con ese ID, o el primero. */
  workspace(workspaceId?: string): FakeWorkspace {
    const found = workspaceId ? this.workspaces.find((item) => item.workspaceId === workspaceId) : this.workspaces[0];
    if (!found) throw new Error('404 workspace not found');
    return found;
  }

  /** Nuevo workspace con el contenido publicado. */
  addWorkspace(name: string, content: Content = this.contentOfVersion(this.liveVersionId)): FakeWorkspace {
    const workspace: FakeWorkspace = {
      ...contentOf(content),
      workspaceId: String(this.nextWorkspace++),
      name,
      base: contentOf(content),
      conflicts: [],
    };
    this.workspaces.push(workspace);
    return workspace;
  }

  addTag(tag: Tag, workspaceId?: string): Tag {
    return this.add('tag', tag, workspaceId);
  }

  addTrigger(trigger: Trigger, workspaceId?: string): Trigger {
    return this.add('trigger', trigger, workspaceId);
  }

  addVariable(variable: Variable, workspaceId?: string): Variable {
    return this.add('variable', variable, workspaceId);
  }

  addFolder(name: string, workspaceId?: string): Folder {
    const folder = { ...this.ids(), folderId: String(this.nextId++), name, fingerprint: newFingerprint() };
    this.workspace(workspaceId).folder.push(folder);
    return folder;
  }

  /** Instala una plantilla de la galería como si ya estuviera en el contenedor. */
  addGalleryTemplate(
    gallery: {
      owner: string;
      repository: string;
      sha?: string;
      galleryTemplateId?: string;
      templateData?: string;
      name?: string;
    },
    workspaceId?: string
  ): Template {
    const templateId = String(this.nextId++);
    const template: Template = {
      ...this.ids(),
      templateId,
      name: gallery.name ?? gallery.repository,
      templateData: gallery.templateData ?? '',
      fingerprint: newFingerprint(),
      galleryReference: {
        host: 'github.com',
        owner: gallery.owner,
        repository: gallery.repository,
        version: gallery.sha ?? 'sha-mas-reciente',
        galleryTemplateId: gallery.galleryTemplateId ?? galleryTemplateIdFor(gallery.owner, gallery.repository),
      },
    };
    this.workspace(workspaceId).customTemplate.push(template);
    return template;
  }

  enableBuiltIns(types: string[], workspaceId?: string): void {
    this.workspace(workspaceId).builtInVariable.push(
      ...types.map((type) => ({ ...this.ids(), type, name: builtInName(type) }))
    );
  }

  /** Versión con el contenido dado, sin pasar por un workspace. */
  addVersion(version: Partial<Version> = {}): Version {
    const containerVersionId = version.containerVersionId ?? String(this.nextVersion);
    this.nextVersion = Math.max(this.nextVersion, Number(containerVersionId)) + 1;
    const created: Version = {
      ...this.ids(),
      ...structuredClone(version),
      containerVersionId,
      fingerprint: newFingerprint(),
    };
    this.versions.push(created);
    return created;
  }

  /** Lo que hace la persona en la web de GTM. */
  publish(containerVersionId: string): void {
    if (!this.versions.some((item) => item.containerVersionId === containerVersionId))
      throw new Error('404 version not found');
    this.liveVersionId = containerVersionId;
  }

  /** Crea y publica una versión con el workspace, que queda sin cambios pendientes y con el mismo ID. */
  publishWorkspace(name = 'Publicada', workspaceId?: string): Version {
    const workspace = this.workspace(workspaceId);
    const version = this.addVersion({ name, ...contentOf(workspace) });
    this.publish(version.containerVersionId!);
    workspace.base = contentOf(workspace);
    return version;
  }

  findTag(name: string, workspaceId?: string): Tag | undefined {
    return this.workspace(workspaceId).tag.find((tag) => tag.name === name);
  }

  version(containerVersionId: string): Version | undefined {
    return this.versions.find((item) => item.containerVersionId === containerVersionId);
  }

  /** Copia del workspace como versión nueva; GTM cambia el workspace por otro. */
  createVersion(workspaceId: string, name?: string, notes?: string): Version {
    const workspace = this.workspace(workspaceId);
    const content = contentOf(workspace);
    const version = this.addVersion({ name, description: notes, ...content });
    if (this.rotatesWorkspace) {
      this.workspaces.splice(this.workspaces.indexOf(workspace), 1);
      this.addWorkspace(workspace.name, content);
    }
    return version;
  }

  ids() {
    return { accountId: this.accountId, containerId: this.containerId };
  }

  add<T extends Tag | Trigger | Variable>(kind: EntityKind, entity: T, workspaceId?: string): T {
    const workspace = this.workspace(workspaceId);
    const key = ENTITY_ID[kind];
    const rows = workspace[kind] as Row[];
    const row = {
      ...this.ids(),
      workspaceId: workspace.workspaceId,
      ...structuredClone(entity),
      fingerprint: newFingerprint(),
    } as unknown as Row;
    if (rows.some((other) => other.name === row.name))
      throw new Error(`400 Found entity with duplicate name "${String(row.name)}"`);
    row[key] ??= String(this.nextId++);
    this.nextId = Math.max(this.nextId, Number(row[key]) + 1 || 0);
    rows.push(row);
    return row as T;
  }

  private contentOfVersion(containerVersionId: string | null): Content {
    const version = containerVersionId ? this.version(containerVersionId) : undefined;
    return { ...emptyContent(), ...(version ? contentOf({ ...emptyContent(), ...version } as Content) : {}) };
  }
}

/** ID estable que GTM asigna a una plantilla de la galería; define el tipo `cvt_<id>` de su tag. */
export const galleryTemplateIdFor = (owner: string, repository: string) =>
  `G${[...`${owner}/${repository}`.toLowerCase()].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 1_000_000, 7)}`;

/** `clickElement` y `CLICK_ELEMENT` → «Click Element». */
const builtInName = (type: string) =>
  type
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .split('_')
    .map((word) =>
      /^(id|url)$/i.test(word) ? word.toUpperCase() : word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()
    )
    .join(' ');

const READS = new Set(['get', 'list', 'live', 'latest', 'getStatus', 'quickPreview', 'lookup', 'snippet']);

class FakeGtm {
  containers: FakeContainer[] = [];
  /** Todas las llamadas que salieron, en orden. */
  calls: FakeCall[] = [];
  /** Responde las consultas de Analytics, si la prueba las necesita. */
  ga4: ((tool: string, args: Args) => unknown) | null = null;
  private failures: Array<{ matches: (call: FakeCall) => boolean; text: string; remaining: number }> = [];

  reset(): void {
    this.containers = [];
    this.calls = [];
    this.ga4 = null;
    this.failures = [];
  }

  addContainer(
    options: { accountId?: string; containerId?: string; publicId?: string; name?: string } = {}
  ): FakeContainer {
    const number = this.containers.length + 1;
    const container = new FakeContainer(
      options.accountId ?? '100',
      options.containerId ?? String(200 + number),
      options.publicId ?? `GTM-TEST${number}`,
      options.name ?? `Contenedor ${number}`
    );
    this.containers.push(container);
    return container;
  }

  /** Hace fallar las próximas `times` llamadas, por ejemplo `fail('gtm_tag_write.create', '403 Forbidden')`. */
  fail(call: string, text: string, times = 1): void {
    this.failures.push({ matches: (item) => `${item.tool}.${item.action}` === call, text, remaining: times });
  }

  /** Argumentos de las llamadas a esa acción, por ejemplo `callsTo('gtm_tag_write.create')`. */
  callsTo(call: string): Args[] {
    return this.calls.filter((item) => `${item.tool}.${item.action}` === call).map((item) => item.args);
  }

  /** Acciones que cambian algo en GTM, en orden. */
  writes(): string[] {
    return this.calls
      .filter((item) => !READS.has(item.action) && item.action !== '')
      .map((item) => `${item.tool}.${item.action}`);
  }

  readonly transport: Transport = async (server, tool, args) => {
    const call = { tool, action: typeof args.action === 'string' ? args.action : '', args: structuredClone(args) };
    this.calls.push(call);
    const reply = (value: unknown, isError = false): ToolResult => ({
      isError,
      content: [{ type: 'text', text: typeof value === 'string' && isError ? value : JSON.stringify(value) }],
    });
    try {
      const failure = this.failures.find((item) => item.remaining > 0 && item.matches(call));
      if (failure) {
        failure.remaining -= 1;
        throw new Error(failure.text);
      }
      if (server === 'ga4') {
        if (!this.ga4) throw new Error(`Falta fakeGtm.ga4 para responder ${tool}`);
        return reply(await this.ga4(tool, args));
      }
      return reply(this.handle(tool, call.action, args));
    } catch (error) {
      return reply(error instanceof Error ? error.message : String(error), true);
    }
  };

  private handle(name: string, action: string, args: Args): unknown {
    // Como Stape: cada herramienta se separa en lectura y escritura.
    const [, tool, kind] = /^(.*)_(read|write)$/.exec(name) ?? [];
    if (!tool || (kind === 'write') === READS.has(action)) throw new Error(`Stape no ofrece ${name}.${action}`);
    if (tool === 'gtm_account') {
      const ids = [...new Set(this.containers.map((item) => item.accountId))];
      return page(
        ids.map((accountId) => ({ accountId, name: `Cuenta ${accountId}` })),
        args
      );
    }
    if (tool === 'gtm_container') {
      const rows = this.containers.filter((item) => item.accountId === args.accountId);
      return page(
        rows.map((item) => ({ ...item.ids(), publicId: item.publicId, name: item.name })),
        args
      );
    }
    const container = this.containers.find(
      (item) => item.accountId === args.accountId && item.containerId === args.containerId
    );
    if (!container) throw new Error('404 container not found');
    switch (tool) {
      case 'gtm_workspace':
        return workspaceAction(container, action, args);
      case 'gtm_tag':
        return entityAction(container, 'tag', action, args);
      case 'gtm_trigger':
        return entityAction(container, 'trigger', action, args);
      case 'gtm_variable':
        return entityAction(container, 'variable', action, args);
      case 'gtm_built_in_variable':
        return builtInAction(container, action, args);
      case 'gtm_folder':
        return folderAction(container, action, args);
      case 'gtm_template':
        return templateAction(container, action, args);
      case 'gtm_environment':
        return page(container.environments, args);
      case 'gtm_version':
        return versionAction(container, action, args);
      case 'gtm_version_header':
        return page(container.versions.map(versionHeader), args);
      default:
        throw new Error(`Acción sin simular: ${name}.${action}`);
    }
  }
}

function page(rows: readonly unknown[], args: Args) {
  const size = Number(args.itemsPerPage ?? 20);
  const start = (Number(args.page ?? 1) - 1) * size;
  return { data: rows.slice(start, start + size), pagination: { hasNextPage: start + size < rows.length } };
}

const configOf = (args: Args) => (args.createOrUpdateConfig ?? {}) as Row;

/** Cambios del workspace respecto a su base, como los informa `getStatus`. */
function workspaceChanges(workspace: FakeWorkspace): tagmanager_v2.Schema$Entity[] {
  return (Object.keys(ENTITY_ID) as EntityKind[]).flatMap((kind) => {
    const key = ENTITY_ID[kind];
    const now = workspace[kind] as Row[];
    const before = workspace.base[kind] as Row[];
    return [
      ...now.flatMap((row) => {
        const old = before.find((item) => item[key] === row[key]);
        if (!old) return [{ changeStatus: 'added', [kind]: row }];
        return withoutFingerprint(old) === withoutFingerprint(row) ? [] : [{ changeStatus: 'updated', [kind]: row }];
      }),
      ...before
        .filter((old) => !now.some((row) => row[key] === old[key]))
        .map((old) => ({ changeStatus: 'deleted', [kind]: old })),
    ];
  });
}

function entityKey(entity: tagmanager_v2.Schema$Entity | undefined): string | null {
  for (const kind of Object.keys(ENTITY_ID) as EntityKind[]) {
    const row = entity?.[kind] as Row | undefined;
    if (row) return `${kind}:${String(row[ENTITY_ID[kind]])}`;
  }
  return null;
}

function workspaceAction(container: FakeContainer, action: string, args: Args): unknown {
  if (action === 'list')
    return page(
      container.workspaces.map(({ workspaceId, name }) => ({ ...container.ids(), workspaceId, name })),
      args
    );
  if (action === 'create') {
    const { workspaceId, name } = container.addWorkspace(String(configOf(args).name));
    return { ...container.ids(), workspaceId, name };
  }
  const workspace = container.workspace(String(args.workspaceId));
  switch (action) {
    case 'remove':
      container.workspaces.splice(container.workspaces.indexOf(workspace), 1);
      return { ok: true };
    case 'get':
      return { ...container.ids(), workspaceId: workspace.workspaceId, name: workspace.name };
    case 'getStatus':
      return { workspaceChange: workspaceChanges(workspace), mergeConflict: workspace.conflicts };
    case 'sync':
      return {
        mergeConflict: workspace.conflicts,
        syncStatus: { mergeConflict: workspace.conflicts.length > 0, syncError: false },
      };
    case 'quickPreview':
      return {
        compilerError: container.compilerError,
        syncStatus: { mergeConflict: workspace.conflicts.length > 0, syncError: false },
      };
    case 'createVersion': {
      if (container.compilerError) return { compilerError: true };
      const config = configOf(args);
      return {
        containerVersion: container.createVersion(
          workspace.workspaceId,
          config.name as string,
          config.description as string
        ),
      };
    }
    case 'resolveConflict': {
      const entity = args.entity as tagmanager_v2.Schema$Entity;
      const key = entityKey(entity);
      workspace.conflicts = workspace.conflicts.filter(
        (item) => (entityKey(item.entityInWorkspace) ?? entityKey(item.entityInBaseVersion)) !== key
      );
      for (const kind of Object.keys(ENTITY_ID) as EntityKind[]) {
        const row = entity[kind] as Row | undefined;
        const index = row
          ? (workspace[kind] as Row[]).findIndex((item) => item[ENTITY_ID[kind]] === row[ENTITY_ID[kind]])
          : -1;
        if (index >= 0) (workspace[kind] as Row[])[index] = structuredClone(row!);
      }
      return {};
    }
    default:
      throw new Error(`Acción sin simular: gtm_workspace.${action}`);
  }
}

function entityAction(container: FakeContainer, kind: EntityKind, action: string, args: Args): unknown {
  const workspace = container.workspace(String(args.workspaceId));
  const rows = workspace[kind] as Row[];
  const key = ENTITY_ID[kind];
  if (action === 'list') return page(rows, args);
  if (action === 'create') return container.add(kind, configOf(args) as Tag, workspace.workspaceId);
  const index = rows.findIndex((row) => row[key] === args[key]);
  if (action === 'revert') {
    const base = (workspace.base[kind] as Row[]).find((row) => row[key] === args[key]);
    const known = index >= 0 ? rows[index]! : base;
    if (!known) throw new Error(`404 ${kind} not found`);
    // Como Stape: sin huella no revierte.
    if (args.fingerprint !== known.fingerprint) throw new Error('409 fingerprint mismatch');
    if (!base) rows.splice(index, 1);
    else if (index >= 0) rows[index] = structuredClone(base);
    else rows.push(structuredClone(base));
    return base ? { [kind]: base } : {};
  }
  if (index < 0) throw new Error(`404 ${kind} not found`);
  const current = rows[index]!;
  if (action === 'get') return current;
  if (action === 'remove') {
    rows.splice(index, 1);
    return { ok: true };
  }
  if (args.fingerprint && args.fingerprint !== current.fingerprint) throw new Error('409 fingerprint mismatch');
  // GTM reemplaza la configuración completa; la carpeta se cambia con su propia acción.
  rows[index] = {
    ...container.ids(),
    workspaceId: workspace.workspaceId,
    [key]: current[key],
    ...(current.parentFolderId ? { parentFolderId: current.parentFolderId } : {}),
    ...configOf(args),
    fingerprint: newFingerprint(),
  };
  return rows[index];
}

function builtInAction(container: FakeContainer, action: string, args: Args): unknown {
  const workspace = container.workspace(String(args.workspaceId));
  if (action === 'list') return page(workspace.builtInVariable, args);
  const types = args.types as string[];
  const repeated = types.find((type) =>
    workspace.builtInVariable.some((item) => item.type?.toLowerCase() === type.toLowerCase())
  );
  if (repeated) throw new Error(`400 built-in variable already enabled: ${repeated}`);
  container.enableBuiltIns(types, workspace.workspaceId);
  return { builtInVariable: workspace.builtInVariable.slice(-types.length) };
}

function folderAction(container: FakeContainer, action: string, args: Args): unknown {
  const workspace = container.workspace(String(args.workspaceId));
  if (action === 'list') return page(workspace.folder, args);
  if (action === 'create') return container.addFolder(String(configOf(args).name), workspace.workspaceId);
  if (!workspace.folder.some((folder) => folder.folderId === args.folderId)) throw new Error('404 folder not found');
  for (const kind of Object.keys(ENTITY_ID) as EntityKind[]) {
    const wanted = (args[ENTITY_ID[kind]] ?? []) as string[];
    for (const row of workspace[kind] as Row[])
      if (wanted.includes(String(row[ENTITY_ID[kind]]))) row.parentFolderId = args.folderId;
  }
  return { ok: true };
}

function templateAction(container: FakeContainer, action: string, args: Args): unknown {
  const workspace = container.workspace(String(args.workspaceId));
  if (action === 'list') return page(workspace.customTemplate, args);
  if (action === 'get') {
    const template = workspace.customTemplate.find((item) => item.templateId === args.templateId);
    if (!template) throw new Error('404 template not found');
    return template;
  }
  if (args.acknowledgePermissions !== true) throw new Error('400 permissions must be acknowledged');
  return container.addGalleryTemplate(
    {
      owner: String(args.galleryOwner),
      repository: String(args.galleryRepository),
      sha: args.gallerySha as string | undefined,
    },
    workspace.workspaceId
  );
}

const PARTS = [
  'tag',
  'trigger',
  'variable',
  'folder',
  'builtInVariable',
  'zone',
  'customTemplate',
  'client',
  'gtagConfig',
  'transformation',
] as const;

function versionHeader(version: Version): Row {
  return Object.fromEntries(Object.entries(version).filter(([key]) => !(PARTS as readonly string[]).includes(key)));
}

function versionAction(container: FakeContainer, action: string, args: Args): unknown {
  const id = action === 'live' ? container.liveVersionId : String(args.containerVersionId);
  const version = id ? container.version(id) : undefined;
  if (!version) throw new Error('404 version not found');
  if (action === 'publish') {
    if (args.fingerprint !== version.fingerprint) throw new Error('400 fingerprint mismatch');
    container.publish(version.containerVersionId!);
    return { containerVersion: versionHeader(version) };
  }
  if (action === 'remove') {
    if (version.containerVersionId === container.liveVersionId)
      throw new Error('400 the published version cannot be deleted');
    container.versions = container.versions.filter((item) => item !== version);
    return { ok: true };
  }
  const part = String(args.resourceType) as (typeof PARTS)[number];
  const { data, pagination } = page((version[part] ?? []) as unknown[], args);
  return {
    version: versionHeader(version),
    summary: Object.fromEntries(PARTS.map((name) => [`${name}Count`, (version[name] ?? []).length])),
    [part]: data,
    [`${part}Pagination`]: pagination,
  };
}

export const fakeGtm = new FakeGtm();

/** Un solo gateway por archivo de prueba, sin esperas reales entre reintentos. */
const callStape: StapeCall = gateway.createGateway(fakeGtm.transport, { sleep: async () => undefined });

/** Módulo que reemplaza a `src/stape/gateway.js`. */
export const gatewayMock = () => ({ ...gateway, callStape });

/** Crea un contenedor y lo registra como propiedad, con el workspace por defecto activo. */
export async function registerTestProperty(
  alias = 'sitio',
  options: Parameters<FakeGtm['addContainer']>[0] & { client?: string; baseUrl?: string } = {}
): Promise<FakeContainer> {
  const { registerProperty, setActiveWorkspace } = await import('../../src/gtm/client.js');
  const container = fakeGtm.addContainer(options);
  await registerProperty({
    alias,
    client: options.client ?? 'Cliente',
    accountId: container.accountId,
    containerId: container.containerId,
    containerPublicId: container.publicId,
    baseUrl: options.baseUrl ?? 'https://sitio.test',
  });
  await setActiveWorkspace(alias, container.workspace().workspaceId);
  return container;
}
