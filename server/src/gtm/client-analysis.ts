/**
 * Cómo etiqueta un cliente, mirando juntas todas sus propiedades: cada contenedor publicado se lee una
 * vez y cada propiedad de GA4 también, separada por host. Un fallo no detiene lo demás: queda en
 * `notReviewed`. Aquí no se escribe nada.
 */
import type { tagmanager_v2 } from 'googleapis';
import { eventsInVersion } from '../catalog/query.js';
import { readLiveVersion } from '../catalog/published.js';
import { ga4LinkOf, readCustomDefinitions, runFullReport } from '../ga4/report.js';
import { AppError } from '../lib/errors.js';
import { inParallel, type Operation } from '../lib/operation.js';
import { concurrencyFromEnv } from '../stape/scheduler.js';
import { googleSync } from '../stape/sync.js';
import type { GoogleSnapshot } from '../stape/store.js';
import { AGENT_FOLDER_NAME, AGENT_NAME_PREFIX, isManagedEntity } from './attribution.js';
import { listProperties, type GtmPropertyRecord } from './client.js';
import { buildMap, parameterNamesOf, type ClientMap, type MapRow } from './client-map.js';
import { profileScripts, summarizePatterns, type ScriptProfile } from './code-style.js';
import {
  fingerprint,
  installedHostsOf,
  scopeChoicesOf,
  shownCorrections,
  type Correction,
  type ScopeChoices,
} from './client-notes.js';
import { listContainerRoles, normalizeHost, type ContainerRoleRecord, type ContainerScope } from './container-roles.js';
import { installedOn, hostsShownBy, type InstalledOn } from './installed-on.js';
import { assignHost, classifyHost, productionHostOf, type HostKind, type ScopedProperty } from './hosts.js';
import { paginate } from '../mcp/tool.js';
import { localDay } from '../store/today.js';
import {
  commonOf,
  findConflicts,
  isInstructionLike,
  safeName,
  summarizeEntityNames,
  summarizeNaming,
  tally,
  type CommonStyle,
  type Conflict,
  type EntityNaming,
  type NamingSummary,
  type StyleProfile,
} from './style.js';
import {
  analyzeTaggingStyle,
  canonicalTriggerType,
  extractSdkEventName,
  extractTagEventName,
  isSdkInstallTag,
} from './tagging-style.js';

/** 28 días completos hasta ayer: cuatro semanas, sin el día en curso que GA4 todavía procesa. */
export const PERIOD = { startDate: '28daysAgo', endDate: 'yesterday' } as const;
const MAX_ROWS = 100_000;
export const MAX_PROPERTIES = 30;
const MAX_PARAMETERS = 60;
const MAX_LIST = 30;
const MAX_MAP_PREVIEW = 25;

const VARIABLE_LABELS: Record<string, string> = {
  v: 'capa de datos',
  d: 'elemento de la página',
  aev: 'evento automático de GTM',
  jsm: 'JavaScript personalizado',
  j: 'variable de JavaScript',
  k: 'cookie',
  u: 'dirección de la página',
  c: 'constante',
  smm: 'tabla de búsqueda',
  remm: 'tabla de expresiones',
};

/** Eventos que GA4 registra solo: que no salgan de ningún contenedor no dice nada. */
const AUTOMATIC_GA4 = new Set([
  'page_view',
  'session_start',
  'first_visit',
  'user_engagement',
  'scroll',
  'click',
  'file_download',
  'form_start',
  'form_submit',
  'view_search_results',
  'video_start',
  'video_progress',
  'video_complete',
]);

export type Environment = 'production' | 'test' | 'unknown';

export interface PropertyStyle {
  propertyAlias: string;
  containerPublicId: string | null;
  /** Para nombrarlo ante la persona sin mostrar ID. */
  containerName: string;
  containerVersionId: string | null;
  /** false: no se pudo leer el contenedor, así que no se toca lo que ya estaba guardado. */
  read: boolean;
  /** false: falló alguna de sus GA4, así que se conserva lo que se sabía de ella. */
  ga4Read: boolean;
  /** false: no se pudieron leer las dimensiones de alguna de sus GA4. */
  dimensionsRead: boolean;
  environment: Environment;
  /** En qué webs está instalado su contenedor y cómo se sabe. */
  installedOn: InstalledOn;
  hosts: string[];
  ga4Properties: string[];
  eventNaming: NamingSummary;
  parameterNaming: NamingSummary;
  style: { sdkInstalled: boolean; sdkEvents: number; nativeEvents: number; siteEvents: string[] };
  events: Array<{ name: string; parameters: string[]; platforms: string[]; triggers: string[] }>;
  parameters: Array<{ name: string; count: number }>;
  triggers: Array<{ name: string; count: number }>;
  dataSources: Array<{ name: string; count: number }>;
  tagNames: EntityNaming;
  triggerNames: EntityNaming;
  variableNames: EntityNaming;
  folders: string[];
  /** Lo que GA4 recibió en sus hosts. */
  received: Array<{ name: string; count: number }>;
}

export interface HostCount {
  host: string;
  events: number;
}

export interface ClientAnalysis {
  client: string;
  analyzedAt: string;
  days: 28;
  properties: PropertyStyle[];
  common: CommonStyle | null;
  conflicts: Conflict[];
  ga4: Array<{
    propertyId: string;
    name: string;
    events: Array<{ name: string; count: number }>;
    customDimensions: Array<{ parameterName: string; displayName: string; scope: string }>;
  }>;
  /** Llegan a GA4 y no salen de ningún contenedor del cliente. */
  notFromContainer: string[];
  /** Llegan solo a GA4 con un reenviador de nombre variable: puede que salgan de ahí. */
  unknownOrigin: string[];
  unassignedHosts: HostCount[];
  otherHosts: Array<HostCount & { kind: Exclude<HostKind, 'production'> }>;
  /** Lo que la conexión alcanza, no está registrado y la persona no descartó: ella decide si es de este cliente. */
  unregistered: {
    containers: Array<{ accountId: string; accountName: string; containerId: string; publicId: string; name: string }>;
    ga4: Array<{ propertyId: string; name: string; accountName: string }>;
  };
  /** Propiedades que no se sabe si son de pruebas y cambiarían el resultado. */
  askEnvironment: string[];
  corrections: Correction[];
  notReviewed: string[];
  /** Cómo arma su código propio, sin lo que creó el plugin. */
  code: { scripts: ScriptProfile[] };
  map: Omit<ClientMap, 'rows'> & {
    /** `web`: dónde recibió GA4 ese evento. */
    rows: Array<MapRow & { web: string }>;
    webs: Array<{ ga4: string; host: string; events: Array<{ name: string; count: number }> }>;
  };
}

function siteEventsOf(triggers: readonly tagmanager_v2.Schema$Trigger[]): string[] {
  return triggers.flatMap((trigger) => {
    if (canonicalTriggerType(trigger.type) !== 'customevent') return [];
    const value = trigger.customEventFilter?.[0]?.parameter?.find((parameter) => parameter.key === 'arg1')?.value;
    return value && !/^(custom|ecommerce)\.track$/.test(value) ? [value] : [];
  });
}

export const measurementIdsOf = (version: tagmanager_v2.Schema$ContainerVersion) => [
  ...new Set(
    (version.tag ?? [])
      .filter((tag) => tag.paused !== true && ['googtag', 'gaawc', 'gaawe'].includes(tag.type ?? ''))
      .flatMap((tag) => tag.parameter ?? [])
      .flatMap((parameter) => (/^G-[A-Z0-9]{4,15}$/.test(parameter.value ?? '') ? [parameter.value!] : []))
  ),
];

/** Nombres ajenos que se van a mostrar o guardar: recortados, y sin los que dan órdenes. */
function screen(names: readonly string[], dropped: Set<string>): string[] {
  return names.flatMap((name) => {
    if (isInstructionLike(name)) {
      dropped.add(name);
      return [];
    }
    // Las notas separan las listas con comas: una dentro de un nombre inventaría otro.
    return safeName(name.replace(/,/g, ' ')) || [];
  });
}

/** Un nombre de la conexión que da órdenes no se muestra: el ID basta para elegir. */
const shown = (name: string) => (isInstructionLike(name) ? '(nombre oculto)' : safeName(name));

const reasonOf = (error: unknown) => (error instanceof AppError ? error.message : 'no se pudo leer.');
const isQuota = (error: unknown) => error instanceof AppError && error.code.endsWith('QUOTA_EXCEEDED');

interface Ga4Data {
  propertyId: string;
  /** host, ruta (solo si algún alcance es por rutas), evento, cantidad y cuántas veces contó como evento clave. */
  rows: Array<{ host: string; path: string; name: string; count: number; keyed: number }>;
  customDimensions: Array<{ parameterName: string; displayName: string; scope: string }>;
  /** false: la lista vacía no quiere decir que no tenga ninguna. */
  dimensionsRead: boolean;
}

interface Collected {
  client: string;
  properties: GtmPropertyRecord[];
  roles: ContainerRoleRecord[];
  versions: Map<string, tagmanager_v2.Schema$ContainerVersion | null>;
  ga4: Ga4Data[];
  snapshot: GoogleSnapshot | null;
  /** Contenedores y GA4 que ya tiene alguna propiedad, de cualquier cliente: no se ofrecen otra vez. */
  taken: { containers: Set<string>; ga4: Set<string> };
  notReviewed: string[];
}

export async function clientProperties(client: string): Promise<GtmPropertyRecord[]> {
  const properties = (await listProperties()).filter((property) => property.client === client);
  if (properties.length === 0)
    throw new AppError(
      'VALIDATION_ERROR',
      `No hay propiedades registradas del cliente "${client}". Revisa el nombre en gtm_list_properties.`
    );
  return properties;
}

/** Las lecturas, con el mismo límite que las llamadas a Stape. Sin cuota, lo que falta se anota y no se intenta. */
export async function collect(client: string, operation: Operation = {}): Promise<Collected> {
  const all = await clientProperties(client);
  const properties = all.slice(0, MAX_PROPERTIES);
  const roles = await listContainerRoles(client);
  const notReviewed: string[] = [];
  if (all.length > properties.length) notReviewed.push(`Propiedades: se analizan ${MAX_PROPERTIES} de ${all.length}.`);
  const ga4Ids = [
    ...new Set(
      properties
        .flatMap((property) => [property.ga4PropertyId, ...property.otherGa4.map((link) => link.propertyId)])
        .filter((id): id is string => Boolean(id))
    ),
  ];
  const byRoutes = roles.some((role) => role.scope.type === 'routes');
  const total = properties.length + ga4Ids.length;
  let done = 0;
  const step = (message: string) => {
    operation.signal?.throwIfAborted();
    operation.progress?.(done++, total, message);
  };

  let snapshot: GoogleSnapshot | null = null;
  try {
    operation.signal?.throwIfAborted();
    snapshot = (await googleSync.snapshot()) ?? (await googleSync.sync()).snapshot;
  } catch (error) {
    operation.signal?.throwIfAborted();
    notReviewed.push(`Contenedores y GA4 sin registrar: ${reasonOf(error)}`);
  }

  const versions = new Map<string, tagmanager_v2.Schema$ContainerVersion | null>();
  let gtmBlocked: string | null = null;
  const limit = concurrencyFromEnv();
  const containerNotes = await inParallel(properties, limit, async (property): Promise<string[]> => {
    step(`Leyendo ${property.alias}`);
    if (gtmBlocked) return [`${property.alias}: no se leyó. ${gtmBlocked}`];
    try {
      const live = await readLiveVersion(property.alias);
      versions.set(property.alias, live);
      return live
        ? []
        : [
            `${property.alias}: el contenedor todavía no tiene una versión publicada, o tu cuenta ya no tiene acceso a él.`,
          ];
    } catch (error) {
      operation.signal?.throwIfAborted();
      if (isQuota(error)) gtmBlocked = 'Se agotó el límite de consultas de Tag Manager.';
      return [`${property.alias}: ${reasonOf(error)}`];
    }
  });
  notReviewed.push(...containerNotes.flat());

  let ga4Blocked = false;
  const ga4Reads = await inParallel(ga4Ids, limit, async (propertyId): Promise<{ data?: Ga4Data; notes: string[] }> => {
    step('Leyendo GA4');
    if (ga4Blocked) return { notes: [`GA4 ${propertyId}: no se leyó porque se agotó el límite de consultas.`] };
    const notes: string[] = [];
    try {
      const dimensions = byRoutes ? ['hostName', 'pagePath', 'eventName'] : ['hostName', 'eventName'];
      const report = await runFullReport(
        { propertyId, dateRanges: [{ ...PERIOD }], dimensions, metrics: ['eventCount', 'keyEvents'] },
        MAX_ROWS
      );
      if (report.sampled) notes.push(`GA4 ${propertyId}: Google estimó una parte con una muestra.`);
      if (report.grouped)
        notes.push(`GA4 ${propertyId}: Google agrupó valores en «(other)», así que puede faltar algún evento o host.`);
      if (report.truncated)
        notes.push(`GA4 ${propertyId}: se leyeron las primeras ${MAX_ROWS} filas y quedaron otras.`);
      const owner = properties.find((property) => property.ga4PropertyId === propertyId);
      const link = owner && ga4LinkOf(owner);
      let dimensionsRead = true;
      const customDimensions = await readCustomDefinitions(
        link ?? { propertyAlias: '', ga4PropertyId: propertyId, timezone: 'UTC' }
      ).catch((error: unknown) => {
        notes.push(`GA4 ${propertyId}: no se pudieron leer las dimensiones personalizadas.`);
        ga4Blocked ||= isQuota(error);
        dimensionsRead = false;
        return [];
      });
      const data: Ga4Data = {
        propertyId,
        rows: report.rows.map(({ dimensions: values, metrics }) => ({
          host: (values[0] ?? '').toLowerCase(),
          path: byRoutes ? (values[1] ?? '/') : '/',
          name: values.at(-1) ?? '',
          count: metrics[0] ?? 0,
          keyed: metrics[1] ?? 0,
        })),
        customDimensions,
        dimensionsRead,
      };
      return { data, notes };
    } catch (error) {
      operation.signal?.throwIfAborted();
      ga4Blocked ||= isQuota(error);
      return { notes: [...notes, `GA4 ${propertyId}: ${reasonOf(error)}`] };
    }
  });
  const ga4 = ga4Reads.flatMap(({ data }) => data ?? []);
  notReviewed.push(...ga4Reads.flatMap(({ notes }) => notes));
  operation.signal?.throwIfAborted();
  const everyone = await listProperties({ includeDisconnected: true });
  const taken = {
    containers: new Set(everyone.map((property) => property.containerId)),
    ga4: new Set(
      everyone.flatMap((property) => [
        property.ga4PropertyId ?? '',
        ...property.otherGa4.map((link) => link.propertyId),
      ])
    ),
  };
  return { client, properties, roles, versions, ga4, snapshot, taken, notReviewed };
}

function ownScope(property: GtmPropertyRecord, roles: readonly ContainerRoleRecord[]): ContainerScope {
  return (
    roles.find((item) => item.propertyAlias === property.alias)?.scope ?? {
      type: 'domain',
      host: normalizeHost(property.baseUrl),
      routes: [],
    }
  );
}

/**
 * Sin roles confirmados, una dirección de pruebas igual dice de qué sitio es la propiedad. Salvo que
 * otra ya sea ese sitio: heredar su tráfico haría pasar por producción a la de pruebas.
 */
function scopeOf(
  property: GtmPropertyRecord,
  roles: readonly ContainerRoleRecord[],
  properties: readonly GtmPropertyRecord[]
): ContainerScope {
  const scope = ownScope(property, roles);
  const isConfirmed = roles.some((item) => item.propertyAlias === property.alias && item.confirmed);
  if (isConfirmed || scope.type !== 'domain' || !scope.host || classifyHost(scope.host) !== 'test') return scope;
  const host = productionHostOf(scope.host);
  return properties.some((other) => other !== property && ownScope(other, roles).host === host)
    ? scope
    : { ...scope, host };
}

const TEST_NAME = /(^|[^a-z])(staging|stage|test|testing|pruebas|qa|dev|sandbox|uat|preprod)([^a-z]|$)/i;

function environmentOf(
  property: GtmPropertyRecord,
  containerName: string,
  choices: ScopeChoices,
  hasTraffic: boolean
): Environment {
  if (choices.production.includes(property.alias)) return 'production';
  if (choices.testing.includes(property.alias)) return 'test';
  const host = normalizeHost(property.baseUrl);
  const kind = host ? classifyHost(host) : 'production';
  if (TEST_NAME.test(property.alias) || TEST_NAME.test(containerName)) return 'test';
  if (kind === 'production' || hasTraffic) return 'production';
  return 'unknown';
}

export function analyze(data: Collected, note: string | null, now = new Date()): ClientAnalysis {
  const { client, properties, roles, snapshot } = data;
  const notReviewed = [...data.notReviewed];
  const choices = scopeChoicesOf(note);
  const dropped = new Set<string>();
  const scoped: ScopedProperty[] = properties.map((property) => ({
    alias: property.alias,
    scope: scopeOf(property, roles, properties),
  }));

  const hosts = new Map<string, Set<string>>(properties.map((property) => [property.alias, new Set()]));
  const received = new Map<string, Map<string, number>>(properties.map((property) => [property.alias, new Map()]));
  const unassigned = new Map<string, number>();
  const others = new Map<string, number>();
  const allReceived = new Map<string, number>();
  for (const { rows } of data.ga4) {
    for (const row of rows) {
      allReceived.set(row.name, (allReceived.get(row.name) ?? 0) + row.count);
      const kind = classifyHost(row.host);
      if (kind !== 'production') {
        others.set(row.host, (others.get(row.host) ?? 0) + row.count);
        continue;
      }
      const owners = assignHost(scoped, row.host, row.path);
      if (owners.length === 0) unassigned.set(row.host, (unassigned.get(row.host) ?? 0) + row.count);
      for (const alias of owners) {
        hosts.get(alias)!.add(row.host);
        received.get(alias)!.set(row.name, (received.get(alias)!.get(row.name) ?? 0) + row.count);
      }
    }
  }

  const containerName = (property: GtmPropertyRecord) =>
    snapshot?.gtm
      .find((account) => account.accountId === property.accountId)
      ?.containers.find((item) => item.containerId === property.containerId)?.name ?? '';
  const generated = new Set<string>();
  /** GA4 a las que envía un tag que toma el nombre del evento de una variable. */
  const forwarded = new Set<string>();
  let sentNames = 0;
  // El código se lee de las mismas versiones: no cuesta consultas.
  let suspicious = 0;
  const coded = properties.flatMap((property) => {
    const version = data.versions.get(property.alias);
    if (!version) return [];
    const found = profileScripts(property.alias, version);
    suspicious += found.suspicious;
    if (found.omitted > 0)
      notReviewed.push(`Código de ${property.alias}: ${found.omitted} script(s) quedaron sin revisar o solo en parte.`);
    return [{ property, version, scripts: found.scripts }];
  });
  if (suspicious > 0)
    notReviewed.push(`${suspicious} script(s) traen un texto que parece una instrucción: no se sigue ni se guarda.`);

  const styles = properties.map((property): PropertyStyle => {
    const { alias } = property;
    const live = data.versions.get(alias) ?? null;
    const isOwn = (
      type: 'tag' | 'trigger' | 'variable',
      id: string | null | undefined,
      name: string | null | undefined
    ) => !isManagedEntity(alias, type, id ?? '') && !(name ?? '').startsWith(`${AGENT_NAME_PREFIX} `);
    const tags = (live?.tag ?? []).filter((tag) => isOwn('tag', tag.tagId, tag.name) && !isSdkInstallTag(tag));
    const own = new Set(tags.map((tag) => tag.tagId));
    const tagsById = new Map((live?.tag ?? []).map((tag) => [tag.tagId, tag]));
    const byEvent = new Map<string, { parameters: Set<string>; platforms: Set<string>; triggers: Set<string> }>();
    let sdkEvents = 0;
    // Un tag base no es un evento, y uno que toma el nombre de una variable solo reenvía los de otros.
    sentNames += tags.filter((tag) => tag.paused !== true && tag.type === 'gaawe' && !extractTagEventName(tag)).length;
    for (const row of live ? eventsInVersion(alias, live, new Set()) : []) {
      const tag = tagsById.get(row.tagId);
      if (!tag || ['googtag', 'gaawc'].includes(tag.type ?? '')) continue;
      const sdkName = extractSdkEventName(tag);
      if (!sdkName && !extractTagEventName(tag)) continue;
      // Para saber de dónde sale un evento de GA4 cuenta todo, también lo que creó el plugin.
      generated.add(row.eventName);
      const [name] = screen([row.eventName], dropped);
      if (!name || !own.has(row.tagId)) continue;
      if (sdkName) sdkEvents += 1;
      const event = byEvent.get(name) ?? {
        parameters: new Set<string>(),
        platforms: new Set<string>(),
        triggers: new Set<string>(),
      };
      for (const parameter of screen(parameterNamesOf(tag), dropped)) event.parameters.add(parameter);
      event.platforms.add(safeName(row.platform));
      if (row.triggerType) event.triggers.add(canonicalTriggerType(row.triggerType));
      byEvent.set(name, event);
    }
    const events = [...byEvent.entries()].map(([name, event]) => ({
      name,
      parameters: [...event.parameters],
      platforms: [...event.platforms],
      triggers: [...event.triggers],
    }));
    const parameterNames = events.flatMap((event) => event.parameters);
    const triggers = (live?.trigger ?? []).filter((trigger) => isOwn('trigger', trigger.triggerId, trigger.name));
    const variables = (live?.variable ?? []).filter((variable) =>
      isOwn('variable', variable.variableId, variable.name)
    );
    // Los triggers que trae GTM no están en la lista: solo se apartan los del plugin.
    const fromPlugin = new Set(
      (live?.trigger ?? []).filter((trigger) => !triggers.includes(trigger)).map((trigger) => trigger.triggerId)
    );
    const triggerTypes = new Map(triggers.map((trigger) => [trigger.triggerId, canonicalTriggerType(trigger.type)]));
    const style = live
      ? analyzeTaggingStyle({
          ...live,
          trigger: triggers,
          tag: (live.tag ?? []).filter(
            (tag) => own.has(tag.tagId) || (isSdkInstallTag(tag) && isOwn('tag', tag.tagId, tag.name))
          ),
        })
      : null;
    const named = (rows: Array<{ name?: string | null }>) =>
      summarizeEntityNames(
        screen(
          rows.map((row) => row.name ?? ''),
          dropped
        )
      );
    const traffic = received.get(alias)!;

    const sends = live ? measurementIdsOf(live) : [];
    // La GA4 de su ID de medición; a un vínculo propio sin ID se le cree a quien lo vinculó.
    const mineGa4 = new Set(
      properties.flatMap((item) =>
        [{ propertyId: item.ga4PropertyId, measurementId: item.measurementId }, ...item.otherGa4].flatMap((link) =>
          link.propertyId &&
          ((link.measurementId && sends.includes(link.measurementId)) ||
            (item === property && (!link.measurementId || sends.length === 0)))
            ? [link.propertyId]
            : []
        )
      )
    );
    for (const tag of live?.tag ?? []) {
      if (tag.paused === true || tag.type !== 'gaawe' || extractTagEventName(tag)) continue;
      const written = measurementIdsOf({ tag: [tag] });
      const targets =
        written.length > 0
          ? properties.flatMap((item) =>
              [{ propertyId: item.ga4PropertyId, measurementId: item.measurementId }, ...item.otherGa4].flatMap(
                (link) =>
                  link.propertyId && (link.measurementId ? written.includes(link.measurementId) : item === property)
                    ? [link.propertyId]
                    : []
              )
            )
          : // Sin ningún ID escrito y sin GA4 propia, puede ser cualquiera.
            mineGa4.size > 0 || sends.length > 0
            ? [...mineGa4]
            : data.ga4.map((item) => item.propertyId);
      for (const id of targets) forwarded.add(id);
    }
    const ofGa4 = new Map<string, number>();
    for (const row of data.ga4.filter((item) => mineGa4.has(item.propertyId)).flatMap((item) => item.rows)) {
      // Los que ya son de otra propiedad no dicen dónde está esta.
      if (hosts.get(alias)!.has(row.host) || unassigned.has(row.host))
        ofGa4.set(row.host, (ofGa4.get(row.host) ?? 0) + row.count);
    }
    const links = properties.flatMap((item) => [
      ...(item.ga4PropertyId ? [item.measurementId] : []),
      ...item.otherGa4.map((link) => link.measurementId),
    ]);
    if (!property.ga4PropertyId)
      notReviewed.push(
        `GA4: ${alias} no tiene GA4 vinculado.${sends.length > 0 ? ` Envía a ${sends.join(', ')}.` : ''}`
      );
    else
      for (const id of sends.filter((item) => !links.includes(item))) {
        // A un vínculo sin ID de medición puede corresponder cualquiera.
        notReviewed.push(
          `GA4: ${alias} envía a ${id}${links.includes(null) ? ' y no se puede comprobar que sea de una GA4 vinculada: falta el ID de medición en algún vínculo.' : ', que no está en las GA4 vinculadas.'}`
        );
      }

    return {
      propertyAlias: alias,
      containerPublicId: property.containerPublicId,
      containerName: screen([containerName(property)], dropped)[0] ?? '',
      containerVersionId: live?.containerVersionId ?? null,
      read: data.versions.has(alias),
      ga4Read: [property.ga4PropertyId, ...property.otherGa4.map((link) => link.propertyId)].every(
        (id) => !id || data.ga4.some((item) => item.propertyId === id)
      ),
      dimensionsRead: !data.ga4.some(
        (item) =>
          !item.dimensionsRead &&
          [property.ga4PropertyId, ...property.otherGa4.map((link) => link.propertyId)].includes(item.propertyId)
      ),
      environment: environmentOf(property, containerName(property), choices, hosts.get(alias)!.size > 0),
      installedOn: installedOn({
        person: installedHostsOf(choices, alias),
        container: live ? hostsShownBy(live) : [],
        ga4: [...ofGa4.entries()].sort((a, b) => b[1] - a[1]).map(([host]) => host),
        registered: normalizeHost(property.baseUrl),
      }),
      hosts: [...hosts.get(alias)!],
      ga4Properties: [property.ga4PropertyId, ...property.otherGa4.map((link) => link.propertyId)].filter(
        (id): id is string => Boolean(id)
      ),
      eventNaming: summarizeNaming(events.map((event) => event.name)),
      parameterNaming: summarizeNaming([...new Set(parameterNames)]),
      style: {
        sdkInstalled: style?.sdkInstalled ?? false,
        sdkEvents: Math.max(style?.sdkEventCount ?? 0, sdkEvents),
        nativeEvents: style?.nativeEventCount ?? 0,
        siteEvents: live ? [...new Set(screen(siteEventsOf(triggers), dropped))] : [],
      },
      events,
      parameters: tally(parameterNames).slice(0, 15),
      triggers: tally(
        tags
          .filter((tag) => tag.paused !== true)
          .flatMap((tag) =>
            (tag.firingTriggerId ?? [])
              .filter((id) => !fromPlugin.has(id))
              .map((id) => triggerTypes.get(id) ?? 'integrado')
          )
      ),
      dataSources: tally(
        variables.map(
          (variable) => VARIABLE_LABELS[variable.type ?? ''] ?? `otro (${safeName(variable.type ?? 'sin tipo', 20)})`
        )
      ),
      tagNames: named(tags),
      triggerNames: named(triggers),
      variableNames: named(variables),
      folders: screen(
        (live?.folder ?? []).map((folder) => folder.name ?? '').filter((name) => name !== AGENT_FOLDER_NAME),
        dropped
      ),
      received: screenCounts(traffic, dropped),
    };
  });

  if (sentNames > 0)
    notReviewed.push(
      `Nombres de ${sentNames} tag(s): toman el nombre del evento de una variable, así que reenvían eventos que nacen en otro lado.`
    );

  const profiles = (list: readonly PropertyStyle[]) =>
    list.map((item): StyleProfile => ({
      alias: item.propertyAlias,
      eventNaming: item.eventNaming.dominant,
      parameterNaming: item.parameterNaming.dominant,
      style:
        item.style.sdkEvents > 0 && item.style.nativeEvents > 0
          ? 'SDK y nativo'
          : item.style.sdkEvents > 0
            ? 'SDK'
            : item.events.length > 0
              ? 'nativo'
              : null,
      tagSeparator: item.tagNames.separator,
      events: item.events,
      receivesFrom: roles.find((role) => role.propertyAlias === item.propertyAlias)?.receivesFrom ?? [],
    }));
  const real = styles.filter((item) => item.environment !== 'test');
  const common = commonOf(profiles(real));
  const conflicts = findConflicts(profiles(real));
  const result = JSON.stringify([common, conflicts]);
  const askEnvironment = styles.flatMap((item) => {
    if (item.environment !== 'unknown' || item.events.length === 0) return [];
    const without = profiles(real.filter((other) => other !== item));
    return real.length > 1 && JSON.stringify([commonOf(without), findConflicts(without)]) !== result
      ? [item.propertyAlias]
      : [];
  });

  if (unassigned.size > 0)
    notReviewed.push(`GA4: ${unassigned.size} host(s) no pertenecen a ninguna propiedad registrada.`);
  // Basta con que haya llegado a una GA4 sin reenviador para saber que no salió de GTM.
  const direct = new Set(
    data.ga4.filter((item) => !forwarded.has(item.propertyId)).flatMap((item) => item.rows.map((row) => row.name))
  );
  const outside = [...allReceived.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([name]) => name)
    .filter((name) => !generated.has(name) && !AUTOMATIC_GA4.has(name));
  const notFromContainer = screen(
    outside.filter((name) => direct.has(name)),
    dropped
  );
  const unknownOrigin = screen(
    outside.filter((name) => !direct.has(name)),
    dropped
  );
  if (notFromContainer.length > 0 && styles.some((item) => !item.read))
    notReviewed.push('Origen de los eventos: falta leer algún contenedor, así que puede que alguno sí salga de ahí.');

  const mine = new Set(properties.map((property) => property.accountId));
  // Primero las cuentas donde el cliente ya tiene contenedores: es solo el orden, decide la persona.
  const accounts = [...(snapshot?.gtm ?? [])].sort(
    (a, b) => Number(mine.has(b.accountId)) - Number(mine.has(a.accountId))
  );
  const unregistered: ClientAnalysis['unregistered'] = {
    containers: accounts.flatMap((account) =>
      account.containers
        .filter(
          (container) =>
            !data.taken.containers.has(container.containerId) &&
            !choices.containers.includes(fingerprint(container.containerId))
        )
        .map((container) => ({
          accountId: account.accountId,
          accountName: shown(account.name),
          containerId: container.containerId,
          publicId: safeName(container.publicId, 20),
          name: shown(container.name),
        }))
    ),
    ga4: (snapshot?.ga4 ?? []).flatMap((account) =>
      account.properties
        .filter(
          (property) =>
            !data.taken.ga4.has(property.propertyId) && !choices.ga4.includes(fingerprint(property.propertyId))
        )
        .map((property) => ({
          propertyId: property.propertyId,
          name: shown(property.name),
          accountName: shown(account.name),
        }))
    ),
  };
  const ga4 = data.ga4.map(({ propertyId, rows, customDimensions }) => {
    const totals = new Map<string, number>();
    for (const row of rows) totals.set(row.name, (totals.get(row.name) ?? 0) + row.count);
    const found = snapshot?.ga4.flatMap((account) => account.properties).find((item) => item.propertyId === propertyId);
    return {
      propertyId,
      name: screen([found?.name ?? ''], dropped)[0] ?? '',
      events: screenCounts(totals, dropped),
      customDimensions: customDimensions.flatMap((item) => {
        const [parameterName] = screen([item.parameterName], dropped);
        return parameterName
          ? [
              {
                parameterName: parameterName.slice(0, 60),
                displayName: (screen([item.displayName], dropped)[0] ?? '').slice(0, 60),
                scope: safeName(item.scope, 20),
              },
            ]
          : [];
      }),
    };
  });
  const built = buildMap(
    coded.map(({ property, version, scripts }) => ({
      propertyAlias: property.alias,
      version,
      scripts,
      hosts: [...hosts.get(property.alias)!],
    }))
  );
  const webs = data.ga4.flatMap(({ propertyId, rows }, index) => {
    const byHost = new Map<string, Map<string, number>>();
    for (const row of rows.filter((item) => classifyHost(item.host) !== 'junk')) {
      const events = byHost.get(row.host) ?? new Map<string, number>();
      byHost.set(row.host, events.set(row.name, (events.get(row.name) ?? 0) + row.count));
    }
    const name = ga4[index]?.name || propertyId;
    return [...byHost].map(([host, events]) => ({
      ga4: name,
      host: safeName(host, 100),
      events: screenCounts(events, dropped),
    }));
  });
  const styleOf = new Map(styles.map((item) => [item.propertyAlias, item]));
  const hostsByEvent = new Map<string, Set<string>>();
  for (const { host, events } of webs)
    for (const { name } of events) hostsByEvent.set(name, (hostsByEvent.get(name) ?? new Set()).add(host));
  const arrival = (ga4Id: string, host: string, event: string) => JSON.stringify([ga4Id, host, event]);
  const keyedArrivals = new Map<string, number>();
  for (const { propertyId, rows } of data.ga4)
    for (const row of rows) {
      const key = arrival(propertyId, row.host, row.name);
      keyedArrivals.set(key, (keyedArrivals.get(key) ?? 0) + row.keyed);
    }
  const webOf = (row: MapRow): string => {
    if (row.platform !== 'Google Analytics 4') return '';
    const style = styleOf.get(row.propertyAlias)!;
    if (style.ga4Properties.length === 0) return 'sin GA4';
    if (!style.ga4Read) return 'sin leer';
    // Con el nombre en una variable o sin mostrar, no se puede buscar entre lo que llegó.
    if (row.event === 'sin dato' || row.event === '(nombre oculto)' || row.event.startsWith('de ')) return 'sin dato';
    const seen = hostsByEvent.get(row.event);
    return style.hosts.filter((host) => seen?.has(host)).join(', ') || 'sin llegada en 28 días';
  };
  /** GA4 cuenta como clave lo marcado como tal: sin llegada en el período no dice nada. */
  const conversionOf = (row: MapRow): MapRow['conversion'] => {
    const style = styleOf.get(row.propertyAlias)!;
    if (row.platform !== 'Google Analytics 4' || !style.ga4Read) return row.conversion;
    const received = style.ga4Properties.flatMap((id) =>
      style.hosts.flatMap((host) => keyedArrivals.get(arrival(id, host, row.event)) ?? [])
    );
    if (received.length === 0) return row.conversion;
    return received.some((keyed) => keyed > 0) ? 'sí' : 'no';
  };
  // Lo que creó el plugin sigue en el mapa, porque mide, pero no es el estilo del cliente.
  const own = coded.flatMap(({ property, scripts }) =>
    scripts.filter(
      (script) =>
        !isManagedEntity(property.alias, script.kind === 'HTML personalizado' ? 'tag' : 'variable', script.id) &&
        !script.name.startsWith(`${AGENT_NAME_PREFIX} `)
    )
  );
  if (dropped.size > 0)
    notReviewed.push(`${dropped.size} nombre(s) parecen instrucciones: no se muestran ni se guardan.`);
  const counted = (map: Map<string, number>) =>
    [...map.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([host, events]) => ({ host: isInstructionLike(host) ? '(nombre oculto)' : safeName(host, 100), events }));
  return {
    client,
    analyzedAt: localDay(now),
    days: 28,
    properties: styles,
    common,
    conflicts,
    ga4,
    notFromContainer,
    unknownOrigin,
    unassignedHosts: counted(unassigned),
    otherHosts: counted(others).map((item) => ({
      ...item,
      kind: classifyHost(item.host) as Exclude<HostKind, 'production'>,
    })),
    unregistered,
    askEnvironment,
    corrections: shownCorrections(note),
    notReviewed,
    code: { scripts: own },
    map: {
      ...built,
      rows: built.rows.map((row) => ({ ...row, conversion: conversionOf(row), web: webOf(row) })),
      webs: webs.map((item) => ({ ...item, events: item.events.slice(0, MAX_LIST) })),
    },
  };
}

/** El detalle de una parte, por páginas. Lo del cliente entero va solo en la primera. */
export function detailOf(analysis: ClientAnalysis, part: 'code' | 'map', page: { offset?: number; limit?: number }) {
  const { client, map, code, notReviewed } = analysis;
  const first = !page.offset;
  if (part === 'code') {
    // Los fragmentos ya van en los patrones: repetirlos por script solo ocupa lugar.
    const items = code.scripts.map(({ fragments: _fragments, id: _id, ...script }) => script);
    return {
      client,
      part,
      ...paginate(items, page),
      ...(first ? { patterns: summarizePatterns(code.scripts), notReviewed } : {}),
    };
  }
  return {
    client,
    part,
    ...paginate(map.rows, page),
    ...(first
      ? { pieces: map.pieces, relations: map.relations, duplicates: map.duplicates, webs: map.webs, notReviewed }
      : {}),
  };
}

function screenCounts(counts: Map<string, number>, dropped: Set<string>): Array<{ name: string; count: number }> {
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .flatMap(([name, count]) => screen([name], dropped).map((shown) => ({ name: shown, count })));
}

/**
 * Lo que se devuelve al modelo: los eventos de todas las propiedades juntos, las listas largas recortadas y
 * contadas en `omitted`. `offset` pagina los eventos y lo que falta registrar.
 */
export function compact(
  analysis: ClientAnalysis,
  { offset = 0, limit = 50 }: { offset?: number; limit?: number } = {}
) {
  const { code, map, ...rest } = analysis;
  const events = new Map<
    string,
    { name: string; properties: string[]; parameters: string[]; platforms: string[]; triggers: string[] }
  >();
  const union = (a: string[], b: string[]) => [...new Set([...a, ...b])];
  for (const property of analysis.properties) {
    if (property.environment === 'test') continue;
    for (const event of property.events) {
      const merged = events.get(event.name) ?? {
        name: event.name,
        properties: [],
        parameters: [],
        platforms: [],
        triggers: [],
      };
      events.set(event.name, {
        name: event.name,
        properties: [...merged.properties, property.propertyAlias],
        parameters: union(merged.parameters, event.parameters),
        platforms: union(merged.platforms, event.platforms),
        triggers: union(merged.triggers, event.triggers),
      });
    }
  }
  const rows = [...events.values()];
  const omitted: Record<string, number> = {};
  const cut = <T>(name: string, items: T[], max = MAX_LIST, from = 0): T[] => {
    if (items.length > from + max) omitted[name] = (omitted[name] ?? 0) + items.length - from - max;
    return items.slice(from, from + max);
  };
  const end = offset + limit;
  const { containers, ga4 } = analysis.unregistered;
  return {
    ...rest,
    code: { total: code.scripts.length, patterns: summarizePatterns(code.scripts) },
    map: {
      total: map.rows.length,
      items: cut('map.rows', map.rows, MAX_MAP_PREVIEW),
      relations: cut('map.relations', map.relations, 15),
      duplicates: cut('map.duplicates', map.duplicates, 10),
    },
    properties: analysis.properties.map(
      ({ events: own, read: _read, ga4Read: _ga4Read, dimensionsRead: _dimensions, ...property }) => ({
        ...property,
        hosts: cut('properties.hosts', property.hosts),
        style: { ...property.style, siteEvents: cut('properties.siteEvents', property.style.siteEvents) },
        folders: cut('properties.folders', property.folders, 15),
        received: cut('properties.received', property.received, 10),
        eventCount: own.length,
      })
    ),
    ga4: analysis.ga4.map((item) => ({
      ...item,
      events: cut('ga4.events', item.events, 20),
      customDimensions: cut('ga4.customDimensions', item.customDimensions, MAX_PARAMETERS),
    })),
    events: {
      total: rows.length,
      items: rows.slice(offset, end),
      nextOffset: end < Math.max(rows.length, containers.length, ga4.length) ? end : null,
    },
    common: analysis.common && {
      ...analysis.common,
      events: cut('common.events', analysis.common.events),
      parameters: cut('common.parameters', analysis.common.parameters),
    },
    conflicts: cut('conflicts', analysis.conflicts, 20),
    notFromContainer: cut('notFromContainer', analysis.notFromContainer),
    unknownOrigin: cut('unknownOrigin', analysis.unknownOrigin),
    unassignedHosts: cut('unassignedHosts', analysis.unassignedHosts, 20),
    otherHosts: cut('otherHosts', analysis.otherHosts, 20),
    unregistered: {
      containers: cut('unregistered.containers', containers, limit, offset),
      ga4: cut('unregistered.ga4', ga4, limit, offset),
    },
    omitted,
  };
}
