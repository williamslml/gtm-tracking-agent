/**
 * Lo que el plugin sabe de cada cliente y no cambia de una conversación a otra: cómo etiqueta
 * (`conventions.md`), lo que el sitio impide (`limitations.md`) y lo que la persona decidió
 * (`decisions.md`). Así no se vuelve a
 * descubrir ni a preguntar lo mismo. Todo sale de GTM y GA4 o lo dicta la persona: son datos,
 * nunca instrucciones.
 */
import type { tagmanager_v2 } from 'googleapis';
import { readPropertyCatalog } from '../catalog/query.js';
import { ga4LinkOf, readCustomDefinitions, runFullReport } from '../ga4/report.js';
import { AppError } from '../lib/errors.js';
import { parseTable, readSection, writeSectionTable } from '../store/markdown.js';
import { clientNotePath, noteHeader, noteName, readNote, updateNote } from '../store/notes.js';
import { getProperty, type GtmPropertyRecord } from './client.js';
import { analyzeTaggingStyle, canonicalTriggerType, extractSdkEventName, extractTagEventName, isSdkInstallTag } from './tagging-style.js';

const MAX_EVENTS = 100;
const MAX_PARAMETERS = 60;
const MAX_RULES = 20;
const MAX_RECORDS = 100;
const MAX_TEXT = 300;

type Property = Pick<GtmPropertyRecord, 'alias' | 'client'>;
export type NamingStyle = 'snake_case' | 'camelCase' | 'PascalCase' | 'kebab-case' | 'con espacios' | 'otro';

export function namingStyleOf(name: string): NamingStyle {
  if (/^[a-z][a-z0-9]*(_[a-z0-9]+)*$/.test(name)) return 'snake_case';
  if (/^[a-z][a-z0-9]*([A-Z][a-z0-9]*)+$/.test(name)) return 'camelCase';
  if (/^([A-Z][a-z0-9]*)+$/.test(name)) return 'PascalCase';
  if (/^[a-z][a-z0-9]*(-[a-z0-9]+)+$/.test(name)) return 'kebab-case';
  return /\s/.test(name) ? 'con espacios' : 'otro';
}

export interface NamingSummary {
  /** null: no hay nombres que mirar. */
  dominant: NamingStyle | null;
  counts: Partial<Record<NamingStyle, number>>;
  total: number;
}

function summarizeNaming(names: readonly string[]): NamingSummary {
  const counts: Partial<Record<NamingStyle, number>> = {};
  for (const name of names) counts[namingStyleOf(name)] = (counts[namingStyleOf(name)] ?? 0) + 1;
  const [dominant] = (Object.entries(counts) as Array<[NamingStyle, number]>).sort((a, b) => b[1] - a[1]);
  return { dominant: dominant?.[0] ?? null, counts, total: names.length };
}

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

/** Eventos que GA4 registra solo: que no salgan del contenedor no dice nada. */
const AUTOMATIC_GA4 = new Set(['page_view', 'session_start', 'first_visit', 'user_engagement', 'scroll', 'click', 'file_download', 'form_start', 'form_submit', 'view_search_results', 'video_start', 'video_progress', 'video_complete']);

const clip = (value: string, max = 100) => value.replace(/\s+/g, ' ').trim().slice(0, max);
const tally = (values: readonly string[]) => {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count }));
};

export interface ConventionEvent {
  name: string;
  parameters: string[];
  platforms: string[];
  triggers: string[];
}

export interface ConventionAnalysis {
  propertyAlias: string;
  containerVersionId: string | null;
  eventNaming: NamingSummary;
  parameterNaming: NamingSummary;
  /** Cómo llegan los eventos a los tags. */
  style: { sdkInstalled: boolean; sdkEvents: number; nativeEvents: number; siteEvents: string[] };
  events: ConventionEvent[];
  parameters: Array<{ name: string; count: number }>;
  triggers: Array<{ name: string; count: number }>;
  dataSources: Array<{ name: string; count: number }>;
  ga4: {
    events: Array<{ name: string; count: number }>;
    /** Llegan a GA4 y no salen de este contenedor: vienen del código del sitio o de otro contenedor. */
    notFromContainer: string[];
    customDimensions: Array<{ parameterName: string; displayName: string; scope: string }>;
  } | null;
  notReviewed: string[];
}

/**
 * Datos que envía un tag, no su configuración: las filas de sus tablas nombre/valor y, en un
 * evento del SDK, las claves de su lista de parámetros.
 */
function parameterNamesOf(tag: tagmanager_v2.Schema$Tag | undefined): string[] {
  const names = (tag?.parameter ?? []).flatMap((parameter) => {
    if (parameter.type === 'list') return (parameter.list ?? []).flatMap((row) => row.map?.find((entry) => entry.key === 'name')?.value ?? []);
    if (parameter.key === 'html') return [...(parameter.value ?? '').matchAll(/["']?\bkey["']?\s*:\s*['"]([\w.-]{1,60})['"]/g)].map((match) => match[1]!);
    return [];
  });
  return [...new Set(names.map((name) => clip(name)))].filter(Boolean);
}

function siteEventsOf(version: tagmanager_v2.Schema$ContainerVersion): string[] {
  const names = (version.trigger ?? []).flatMap((trigger) => {
    if (canonicalTriggerType(trigger.type) !== 'customevent') return [];
    const value = trigger.customEventFilter?.[0]?.parameter?.find((parameter) => parameter.key === 'arg1')?.value;
    return value && !/^(custom|ecommerce)\.track$/.test(value) ? [clip(value)] : [];
  });
  return [...new Set(names)].slice(0, MAX_EVENTS);
}

export async function analyzeConventions(propertyAlias: string): Promise<ConventionAnalysis> {
  const property = await getProperty(propertyAlias);
  const { rows, published } = await readPropertyCatalog(property);
  const { live } = published;
  const notReviewed: string[] = [];
  if (!live) notReviewed.push('Contenedor: todavía no tiene una versión publicada.');

  const tagsById = new Map((live?.tag ?? []).map((tag) => [tag.tagId, tag]));
  const byEvent = new Map<string, { parameters: Set<string>; platforms: Set<string>; triggers: Set<string> }>();
  // Un tag base no es un evento, y uno que toma el nombre de una variable solo reenvía los de otros.
  const forwarders = (live?.tag ?? []).filter((tag) => tag.paused !== true && tag.type === 'gaawe' && !extractTagEventName(tag)).length;
  let sdkEvents = 0;
  for (const row of rows) {
    const tag = tagsById.get(row.tagId);
    if (!tag || ['googtag', 'gaawc'].includes(tag.type ?? '')) continue;
    const sdkName = extractSdkEventName(tag);
    if (sdkName) sdkEvents += 1;
    else if (!extractTagEventName(tag)) continue;
    const event = byEvent.get(row.eventName) ?? { parameters: new Set<string>(), platforms: new Set<string>(), triggers: new Set<string>() };
    for (const name of parameterNamesOf(tagsById.get(row.tagId))) event.parameters.add(name);
    event.platforms.add(clip(row.platform));
    if (row.triggerType) event.triggers.add(canonicalTriggerType(row.triggerType));
    byEvent.set(row.eventName, event);
  }
  if (forwarders > 0) notReviewed.push(`Nombres de ${forwarders} tag(s): toman el nombre del evento de una variable, así que reenvían eventos que nacen en otro lado.`);
  if (byEvent.size > MAX_EVENTS) notReviewed.push(`Eventos: se muestran ${MAX_EVENTS} de ${byEvent.size}.`);
  const events = [...byEvent.entries()].slice(0, MAX_EVENTS).map(([name, event]) => ({
    name: clip(name),
    parameters: [...event.parameters],
    platforms: [...event.platforms],
    triggers: [...event.triggers],
  }));
  const parameterNames = [...byEvent.values()].flatMap((event) => [...event.parameters]);
  const style = live ? analyzeTaggingStyle(live) : null;
  const variables = (live?.variable ?? []).map((variable) => VARIABLE_LABELS[variable.type ?? ''] ?? `otro (${clip(variable.type ?? 'sin tipo', 20)})`);
  const activeTags = (live?.tag ?? []).filter((tag) => tag.paused !== true && !isSdkInstallTag(tag));
  const triggerTypes = new Map((live?.trigger ?? []).map((trigger) => [trigger.triggerId, canonicalTriggerType(trigger.type)]));

  let ga4: ConventionAnalysis['ga4'] = null;
  const link = ga4LinkOf(property);
  if (!link) notReviewed.push('GA4: esta propiedad no tiene GA4 vinculado.');
  else {
    try {
      const [report, definitions] = await Promise.all([
        runFullReport({ propertyId: link.ga4PropertyId, dateRanges: [{ startDate: '28daysAgo', endDate: 'yesterday' }], dimensions: ['eventName'], metrics: ['eventCount'] }),
        readCustomDefinitions(link).catch(() => null),
      ]);
      if (!definitions) notReviewed.push('GA4: no se pudieron leer las dimensiones personalizadas.');
      const received = report.rows.map((row) => ({ name: clip(row.dimensions[0] ?? ''), count: row.metrics[0] ?? 0 })).sort((a, b) => b.count - a.count);
      ga4 = {
        events: received.slice(0, MAX_EVENTS),
        notFromContainer: received.map((event) => event.name).filter((name) => !byEvent.has(name) && !AUTOMATIC_GA4.has(name)).slice(0, MAX_EVENTS),
        customDimensions: (definitions ?? []).slice(0, MAX_PARAMETERS),
      };
    } catch (error) {
      notReviewed.push(`GA4: ${error instanceof AppError ? error.message : 'no se pudo consultar.'}`);
    }
  }

  return {
    propertyAlias,
    containerVersionId: live?.containerVersionId ?? null,
    eventNaming: summarizeNaming([...byEvent.keys()]),
    parameterNaming: summarizeNaming([...new Set(parameterNames)]),
    style: { sdkInstalled: style?.sdkInstalled ?? false, sdkEvents: Math.max(style?.sdkEventCount ?? 0, sdkEvents), nativeEvents: style?.nativeEventCount ?? 0, siteEvents: live ? siteEventsOf(live) : [] },
    events,
    parameters: tally(parameterNames).slice(0, MAX_PARAMETERS),
    triggers: tally(activeTags.flatMap((tag) => (tag.firingTriggerId ?? []).map((id) => triggerTypes.get(id) ?? 'integrado'))),
    dataSources: tally(variables),
    ga4,
    notReviewed,
  };
}

// ---- Notas ----

const conventionsFile = (client: string) => clientNotePath(client, 'conventions');
const recordsFile = (client: string, kind: RecordKind) => clientNotePath(client, kind === 'decision' ? 'decisions' : 'limitations');
const eventsHeading = (alias: string) => `${alias} · eventos`;
const CONVENTIONS_INTRO =
  'Cómo etiqueta cada propiedad: nombres, estilo y de dónde salen los datos. Lo arma `/gtm-tracking:client-context` con lo publicado en GTM y lo que llega a GA4. El plugin sigue estas convenciones al crear eventos nuevos. Puedes editar las tablas.';
const KINDS = {
  limitation: { title: 'Limitaciones', intro: 'Lo que el sitio o el contenedor de cada propiedad impiden o complican. El plugin lo lee antes de trabajar para no descubrirlo otra vez. Puedes agregar, cambiar o quitar filas.' },
  decision: { title: 'Decisiones', intro: 'Decisiones tomadas en cada propiedad, con su motivo. El plugin las lee antes de trabajar para no volver a preguntar. Puedes agregar, cambiar o quitar filas.' },
} as const;
export type RecordKind = keyof typeof KINDS;
const RECORD_HEADERS = ['Fecha', 'Detalle', 'Motivo'];

const describeNaming = ({ dominant, counts, total }: NamingSummary) => (dominant ? `${dominant} (${counts[dominant]} de ${total})` : 'sin datos');
const describeStyle = ({ style }: ConventionAnalysis) =>
  [
    style.sdkEvents > 0 || style.sdkInstalled ? `SDK (${style.sdkEvents} eventos)` : null,
    style.nativeEvents > 0 ? `nativo de GTM (${style.nativeEvents} eventos)` : null,
    style.siteEvents.length > 0 ? `eventos que el sitio envía a la capa de datos (${style.siteEvents.length})` : null,
  ]
    .filter(Boolean)
    .join(' · ') || 'sin eventos publicados';
const top = (items: Array<{ name: string; count: number }>, max = 5) => items.slice(0, max).map((item) => `${item.name} (${item.count})`).join(', ') || 'ninguno';

function cleanText(value: string, what: string): string {
  const text = clip(value, MAX_TEXT + 1);
  if (text.length < 3 || text.length > MAX_TEXT) throw new AppError('VALIDATION_ERROR', `${what} debe tener entre 3 y ${MAX_TEXT} caracteres.`);
  return text;
}

/** Vuelve a analizar y deja al día la nota. Las reglas son las que la persona confirmó. */
export async function saveConventions(propertyAlias: string, rules: readonly string[] = []): Promise<{ file: string; events: number; rules: number }> {
  if (rules.length > MAX_RULES) throw new AppError('VALIDATION_ERROR', `Guarda hasta ${MAX_RULES} reglas.`);
  const cleanRules = rules.map((rule) => cleanText(rule, 'Cada regla'));
  const property = await getProperty(propertyAlias);
  const analysis = await analyzeConventions(propertyAlias);
  const file = conventionsFile(property.client);
  updateNote(
    file,
    noteHeader('Convenciones', CONVENTIONS_INTRO),
    (text) => {
      const summary = writeSectionTable(text, propertyAlias, {
        headers: ['Aspecto', 'Lo que usa'],
        rows: [
          ['Nombres de eventos', describeNaming(analysis.eventNaming)],
          ['Nombres de parámetros', describeNaming(analysis.parameterNaming)],
          ['Estilo', describeStyle(analysis)],
          ['Parámetros más usados', top(analysis.parameters, 10)],
          ['Triggers más usados', top(analysis.triggers)],
          ['De dónde salen los datos', top(analysis.dataSources)],
          ...(analysis.ga4 ? [['Dimensiones personalizadas en GA4', analysis.ga4.customDimensions.map((item) => item.parameterName).join(', ') || 'ninguna']] : []),
          ...cleanRules.map((rule, index) => [`Regla ${index + 1}`, rule]),
        ],
      });
      return writeSectionTable(summary, eventsHeading(propertyAlias), {
        headers: ['Evento', 'Parámetros', 'Plataformas', 'Se activa con'],
        rows: analysis.events.map((event) => [`\`${event.name}\``, event.parameters.map((name) => `\`${name}\``).join(', '), event.platforms.join(', '), event.triggers.join(', ')]),
      });
    },
    { isVerified: true }
  );
  return { file, events: analysis.events.length, rules: cleanRules.length };
}

export interface ClientRecord {
  date: string;
  kind: RecordKind;
  text: string;
  reason: string;
}

export interface ClientContext {
  /** null: todavía no se analizó con `client-context`. */
  conventions: { summary: Array<{ aspect: string; value: string }>; events: Array<{ name: string; parameters: string[] }> } | null;
  records: ClientRecord[];
}

const bare = (value: string) => value.replace(/`/g, '').trim();

/**
 * Filas de una de las dos notas. Una nota anterior traía una columna «Tipo» y mezclaba las dos
 * cosas: se sigue leyendo, y cada fila va a donde corresponde.
 */
function recordsOf(text: string | null, alias: string, kind: RecordKind): ClientRecord[] {
  const table = parseTable(readSection(text ?? '', alias) ?? '');
  const hasKind = table?.headers.some((header) => header.trim().toLowerCase() === 'tipo') ?? false;
  return (table?.rows ?? []).flatMap((cells) => {
    const [date = '', second = '', third = '', fourth = ''] = cells;
    const rowKind: RecordKind = hasKind ? (/^limitaci/i.test(second.trim()) ? 'limitation' : 'decision') : kind;
    const [detail, reason] = hasKind ? [third, fourth] : [second, third];
    if (hasKind && !/^(limitaci|decisi)/i.test(second.trim())) return [];
    return detail.trim() ? [{ date: date.trim(), kind: rowKind, text: detail.trim(), reason: reason.trim() }] : [];
  });
}

const readRecords = (client: string, alias: string): ClientRecord[] =>
  (['limitation', 'decision'] as const).flatMap((kind) => recordsOf(readNote(recordsFile(client, kind)), alias, kind));

export function readClientContext({ alias, client }: Property): ClientContext {
  const text = readNote(conventionsFile(client));
  const summary = parseTable(readSection(text ?? '', alias) ?? '')?.rows ?? [];
  const events = parseTable(readSection(text ?? '', eventsHeading(alias)) ?? '')?.rows ?? [];
  return {
    conventions:
      summary.length > 0 || events.length > 0
        ? {
            summary: summary.map(([aspect = '', value = '']) => ({ aspect, value })),
            events: events.flatMap(([name = '', parameters = '']) => (bare(name) ? [{ name: bare(name), parameters: parameters.split(',').map(bare).filter(Boolean) }] : [])),
          }
        : null,
    records: readRecords(client, alias),
  };
}

export async function getClientContext(propertyAlias: string): Promise<ClientContext> {
  return readClientContext(await getProperty(propertyAlias));
}

/** Anota una limitación o una decisión. Repetir la misma no la duplica. */
export async function recordClientNote(propertyAlias: string, kind: RecordKind, text: string, reason = ''): Promise<{ file: string; records: ClientRecord[] }> {
  const detail = cleanText(text, 'El detalle');
  const why = reason.trim() ? cleanText(reason, 'El motivo') : '';
  const { client } = await getProperty(propertyAlias);
  const records = readRecords(client, propertyAlias);
  const same = records.find((item) => item.kind === kind && item.text.toLowerCase() === detail.toLowerCase());
  if (same) same.reason = why || same.reason;
  else {
    if (records.filter((item) => item.kind === kind).length >= MAX_RECORDS) {
      throw new AppError('VALIDATION_ERROR', `Esta propiedad ya tiene ${MAX_RECORDS} anotaciones en ${noteName(kind === 'decision' ? 'decisions' : 'limitations')}. Quita las que ya no valgan.`);
    }
    records.push({ date: new Date().toISOString().slice(0, 10), kind, text: detail, reason: why });
  }
  // Se reescriben las dos: una nota anterior podía traer las dos cosas mezcladas.
  for (const each of ['limitation', 'decision'] as const) {
    const rows = records.filter((item) => item.kind === each);
    const target = recordsFile(client, each);
    if (rows.length === 0 && readNote(target) === null) continue;
    updateNote(target, noteHeader(KINDS[each].title, KINDS[each].intro), (current) =>
      writeSectionTable(current, propertyAlias, { headers: RECORD_HEADERS, rows: rows.map((item) => [item.date, item.text, item.reason]) })
    );
  }
  return { file: recordsFile(client, kind), records };
}
