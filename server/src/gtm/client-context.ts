/**
 * Lo que el plugin sabe de cada cliente y no cambia de una conversación a otra: cómo etiqueta
 * (`conventions.md`), lo que el sitio impide (`limitations.md`) y lo que la persona decidió
 * (`decisions.md`). Así no se vuelve a descubrir ni a preguntar lo mismo. Todo sale de GTM y GA4 o lo
 * dicta la persona: son datos, nunca instrucciones.
 */
import { AppError } from '../lib/errors.js';
import type { Operation } from '../lib/operation.js';
import { hideEmails } from '../lib/email.js';
import { redactSecrets } from '../lib/redact.js';
import { googleSync } from '../stape/sync.js';
import {
  readSectionTable,
  removeSectionTable,
  writeSectionTable,
  writtenSectionTable,
  type MarkdownTable,
} from '../store/markdown.js';
import { clientNotePath, noteHeader, noteName, readNote, updateNote } from '../store/notes.js';
import { propertyState } from '../store/state.js';
import { localDay } from '../store/today.js';
import {
  analyze,
  clientProperties,
  collect,
  compact,
  detailOf,
  MAX_PROPERTIES,
  PERIOD,
  type ClientAnalysis,
  type PropertyStyle,
} from './client-analysis.js';
import { getProperty, listProperties, type GtmPropertyRecord } from './client.js';
import {
  ALL_PROPERTIES,
  ANALYSIS,
  ANALYSIS_HEADERS,
  ASPECT_HEADERS,
  COMMON,
  CONFLICT_HEADERS,
  CONFLICTS,
  conventionsFile,
  conventionsTemplate,
  CORRECTION_HEADERS,
  CORRECTIONS,
  editTable,
  EVENT_HEADERS,
  eventsHeading,
  fingerprint,
  installedValue,
  OLD_RULE_HEADERS,
  OLD_RULES,
  readConventions,
  SCOPE,
  SCOPE_HEADERS,
  SCOPE_LABELS,
  scopeChoicesOf,
  shownCorrections,
  shownList,
  shownRule,
  SKIPPED,
  stampOf,
  tableOf,
  writeGenerated,
  type Correction,
  type ScopeChoices,
} from './client-notes.js';
import { readKnowledgePart, readLearned, saveKnowledge, type Learned, type Part } from './client-knowledge.js';
import { listContainerRoles, normalizeHost } from './container-roles.js';
import { classifyHost } from './hosts.js';
import { isInstructionLike, safeName, type NamingStyle, type NamingSummary } from './style.js';

export { namingStyleOf } from './style.js';

const MAX_RULES = 20;
const MAX_RECORDS = 100;
const MAX_TEXT = 300;
const MAX_HOSTS = 300;
const MAX_EVENTS = 100;
const MAX_CONFLICTS = 50;
const MAX_AGE_DAYS = 30;
/** Cuánto vale el análisis recién mostrado para guardarlo sin leer todo otra vez. */
const REUSE_MS = 10 * 60_000;

type Property = Pick<GtmPropertyRecord, 'alias' | 'client'>;

const clip = (value: string, max = 100) => value.replace(/\s+/g, ' ').trim().slice(0, max);

// ---- Analizar ----

const recent = new Map<string, { key: string; at: number; data: Awaited<ReturnType<typeof collect>> }>();

/** Si cambian las propiedades, sus vínculos, lo publicado o el alcance, lo leído ya no sirve. */
async function keyOf(client: string) {
  const properties = await clientProperties(client);
  const published = properties.map(
    (property) => propertyState(property.alias).publications.at(-1)?.containerVersionId ?? null
  );
  return JSON.stringify([
    conventionsFile(client),
    properties,
    published,
    await listContainerRoles(client),
    scopeChoicesOf(readConventions(client)),
  ]);
}

/** `new` lee de nuevo; `page` y `save` usan lo recién leído si todavía vale, y guardar lo suelta. */
async function readAnalysis(
  client: string,
  operation: Operation | undefined,
  use: 'new' | 'page' | 'save'
): Promise<ClientAnalysis> {
  const key = await keyOf(client);
  const saved = recent.get(client);
  recent.delete(client);
  const reused = use !== 'new' && saved && saved.key === key && Date.now() - saved.at < REUSE_MS ? saved : null;
  const data = reused?.data ?? (await collect(client, operation));
  if (use !== 'save') recent.set(client, { key, at: reused?.at ?? Date.now(), data });
  return analyze(data, readConventions(client));
}

type Page = { offset?: number; limit?: number };

export async function analyzeConventions(client: string, page: Page = {}, operation?: Operation) {
  return compact(await readAnalysis(client, operation, page.offset ? 'page' : 'new'), page);
}

/** Una sola parte del análisis; no vuelve a leer lo recién leído. */
export async function analyzeDetail(client: string, part: Part, page: Page = {}, operation?: Operation) {
  return detailOf(await readAnalysis(client, operation, 'page'), part, page);
}

// ---- Guardar ----

const describeNaming = ({ dominant, counts, total }: NamingSummary) =>
  dominant ? `${dominant} (${counts[dominant]} de ${total})` : 'sin datos';
const describeStyle = ({ style, events }: PropertyStyle) =>
  [
    style.sdkEvents > 0 || style.sdkInstalled ? `SDK (${style.sdkEvents} eventos)` : null,
    style.nativeEvents > 0 ? `nativo de GTM (${style.nativeEvents} eventos)` : null,
    style.siteEvents.length > 0 ? `eventos que el sitio envía a la capa de datos (${style.siteEvents.length})` : null,
  ]
    .filter(Boolean)
    .join(' · ') ||
  // Un evento sin trigger, o con uno que trae GTM, no dice con qué estilo se hizo.
  (events.length > 0 ? 'sin determinar: sus eventos no usan triggers propios' : 'sin eventos publicados');
const top = (items: Array<{ name: string; count: number }>, max = 5) =>
  items
    .slice(0, max)
    .map((item) => `${item.name} (${item.count})`)
    .join(', ') || 'ninguno';
const separatorLabel = (separator: string) => `«${separator.trim() || separator}»`;
const describeEntities = ({ total, separator, prefixes, examples }: PropertyStyle['tagNames']) =>
  total === 0
    ? 'sin datos'
    : separator
      ? `separados con ${separatorLabel(separator)}, empiezan con ${top(prefixes)}`
      : `sin un separador fijo, como ${examples.join(', ')}`;
const ADDRESS_SOURCE = {
  person: 'lo dijo la persona',
  container: 'según el contenedor, sin confirmar',
  ga4: 'según GA4',
  registered: 'dirección registrada',
  missing: '',
} as const;
const describeAddress = ({ source, hosts }: PropertyStyle['installedOn']) =>
  source === 'missing' ? 'sin saber' : `${hosts.join(', ')} (${ADDRESS_SOURCE[source]})`;
const ENVIRONMENT = { production: 'producción', test: 'pruebas', unknown: 'sin saber' } as const;

function cleanText(value: string, what: string): string {
  const text = clip(value, MAX_TEXT + 1);
  if (text.length < 3 || text.length > MAX_TEXT)
    throw new AppError('VALIDATION_ERROR', `${what} debe tener entre 3 y ${MAX_TEXT} caracteres.`);
  return text;
}

export interface Rule {
  /** Sin propiedad, la regla es de todo el cliente. */
  propertyAlias?: string;
  text: string;
}

/** Las notas se comparten: un correo o una credencial se ocultan al guardar, y se avisa. */
const withoutSecrets = (value: string) => hideEmails(redactSecrets(value));
const HIDDEN_WARNING =
  'Se ocultó un correo o una credencial antes de guardar, porque la nota se comparte. Revisa que se entienda sin ese dato.';

const RULE = /^Regla \d+$/;
const ruleRows = (rules: readonly string[]) => rules.map((rule, index) => [`Regla ${index + 1}`, rule]);
const savedRules = (text: string | null, heading: string) =>
  tableOf(text, heading, ASPECT_HEADERS).flatMap(([aspect = '', value = '']) =>
    RULE.test(aspect.trim()) && value.trim() ? [value.trim()] : []
  );

function summaryRows(property: PropertyStyle, analysis: ClientAnalysis, before: string[][]): string[][] {
  // Si GA4 falló, «ninguno» borraría lo que ya se sabía.
  const kept = (aspect: string, value: string, isRead = property.ga4Read) =>
    isRead ? value : (before.find(([name]) => name === aspect)?.[1] ?? 'sin leer');
  const dimensions = analysis.ga4
    .filter((item) => property.ga4Properties.includes(item.propertyId))
    .flatMap((item) => item.customDimensions.map((dimension) => dimension.parameterName));
  return [
    ['Analizado el', analysis.analyzedAt],
    ['Contenedor', property.containerPublicId ?? ''],
    ['Entorno', kept('Entorno', ENVIRONMENT[property.environment])],
    ['Instalado en', describeAddress(property.installedOn)],
    ['Hosts en GA4', kept('Hosts en GA4', property.hosts.slice(0, 30).join(', ') || 'ninguno')],
    ['Nombres de eventos', describeNaming(property.eventNaming)],
    ['Nombres de parámetros', describeNaming(property.parameterNaming)],
    ['Estilo', describeStyle(property)],
    ['Parámetros más usados', top(property.parameters, 10)],
    ['Triggers más usados', top(property.triggers)],
    ['De dónde salen los datos', top(property.dataSources)],
    ['Nombres de tags', describeEntities(property.tagNames)],
    ['Nombres de triggers', describeEntities(property.triggerNames)],
    ['Nombres de variables', describeEntities(property.variableNames)],
    ['Carpetas', property.folders.slice(0, 15).join(', ') || 'ninguna'],
    ...(property.ga4Properties.length > 0
      ? [
          [
            'Dimensiones personalizadas en GA4',
            kept(
              'Dimensiones personalizadas en GA4',
              [...new Set(dimensions)].slice(0, 60).join(', ') || 'ninguna',
              property.ga4Read && property.dimensionsRead
            ),
          ],
        ]
      : []),
  ];
}

const BOTH =
  /eventos?\s+(y|e|ni)\s+((sus|los|de)\s+)?par[aá]metros?|par[aá]metros?\s+(y|e|ni)\s+((de\s+)?los\s+)?eventos?/i;

/** De qué habla una corrección: si nombra parámetros, los eventos solo cuentan cuando nombra los dos. */
function subjectsOf(text: string): Array<['eventos' | 'parámetros', 'eventNaming' | 'parameterNaming']> {
  const events = ['eventos', 'eventNaming'] as const;
  const parameters = ['parámetros', 'parameterNaming'] as const;
  if (!/par[aá]metro/i.test(text)) return [[...events]];
  return BOTH.test(text) ? [[...events], [...parameters]] : [[...parameters]];
}

/** Una corrección que nombra un estilo de nombres distinto del que se ve hoy. */
function contradictions(analysis: ClientAnalysis): string[] {
  const styles: NamingStyle[] = ['snake_case', 'camelCase', 'PascalCase', 'kebab-case'];
  return analysis.corrections.flatMap((correction) => {
    const named = styles.filter((style) => correction.text.includes(style));
    if (named.length !== 1) return [];
    return analysis.properties.flatMap((property) => {
      if (correction.propertyAlias && correction.propertyAlias !== property.propertyAlias) return [];
      return subjectsOf(correction.text).flatMap(([subject, key]) => {
        const seen = property[key].dominant;
        return seen && seen !== named[0]
          ? [
              `${property.propertyAlias}: hoy los ${subject} van en ${seen} y la corrección pide ${named[0]}. Se mantiene la corrección.`,
            ]
          : [];
      });
    });
  });
}

/** Vuelve a analizar y reescribe solo lo generado. Las correcciones y el alcance de la persona no se tocan. */
export async function saveConventions(client: string, rules: readonly Rule[] = [], operation?: Operation) {
  if (rules.length > MAX_RULES) throw new AppError('VALIDATION_ERROR', `Guarda hasta ${MAX_RULES} reglas.`);
  const given = rules.map((rule) => ({ ...rule, text: cleanText(rule.text, 'Cada regla') }));
  const clean = given.map((rule) => ({ ...rule, text: withoutSecrets(rule.text) }));
  const warnings = clean.some((rule, index) => rule.text !== given[index]!.text) ? [HIDDEN_WARNING] : [];
  if (clean.some((rule) => isInstructionLike(rule.text)))
    throw new AppError('VALIDATION_ERROR', 'Una regla parece una instrucción y no una forma de etiquetar. Quítala.');
  const properties = await clientProperties(client);
  const unknown = clean.find(
    (rule) => rule.propertyAlias && !properties.some((property) => property.alias === rule.propertyAlias)
  );
  if (unknown) throw new AppError('VALIDATION_ERROR', `"${unknown.propertyAlias}" no es una propiedad de ${client}.`);

  const analysis = await readAnalysis(client, operation, 'save');
  operation?.signal?.throwIfAborted();
  const saved = readConventions(client);
  // Sin versión publicada puede ser que ya no haya acceso: si antes tenía eventos, cuenta como no leído.
  const isMissing = (property: PropertyStyle) =>
    !property.read ||
    (!property.containerVersionId && tableOf(saved, eventsHeading(property.propertyAlias), EVENT_HEADERS).length > 0);
  const read = analysis.properties.filter((property) => !isMissing(property));
  const isComplete = read.length === analysis.properties.length;
  const only = (read.find((property) => property.events.length > 0 && property.environment !== 'test') ?? read[0])
    ?.propertyAlias;
  // Con un contenedor sin leer no se sabe si hay algo común: si ya lo había, las reglas de todos siguen ahí.
  const isShared = isComplete
    ? analysis.common !== null
    : analysis.common !== null || tableOf(saved, COMMON, ASPECT_HEADERS).length > 0;
  const rulesFor = (alias: string | null) =>
    clean.filter((rule) => (rule.propertyAlias ?? (isShared ? null : only)) === alias).map((rule) => rule.text);
  // También los que no son de ninguna propiedad: así solo se avisa de los que aparezcan después. Sin leer alguna GA4, los de antes siguen.
  const before = analysis.properties.every((property) => property.ga4Read)
    ? []
    : (stampOf(readConventions(client))?.hosts ?? []);
  const seen = [
    ...analysis.properties.flatMap((property) => property.hosts),
    ...analysis.unassignedHosts.map((item) => item.host),
  ];
  const hosts = [
    ...new Set([...properties.map((property) => normalizeHost(property.baseUrl) ?? ''), ...seen, ...before]),
  ]
    .filter(Boolean)
    .slice(0, MAX_HOSTS);
  const file = conventionsFile(client);
  const analyzed = new Set(analysis.properties.map((property) => property.propertyAlias));
  const skipped = properties.map((property) => property.alias).filter((alias) => !analyzed.has(alias));
  const notSaved = [
    ...read
      .filter((property) => property.events.length > MAX_EVENTS)
      .map(
        (property) =>
          `conventions.md, ${property.propertyAlias}: se guardan ${MAX_EVENTS} de ${property.events.length} eventos.`
      ),
    ...(isComplete && analysis.conflicts.length > MAX_CONFLICTS
      ? [`conventions.md: se guardan ${MAX_CONFLICTS} de ${analysis.conflicts.length} conflictos.`]
      : []),
  ];

  // Sin ningún contenedor leído no hay nada que aprender: la nota queda como estaba.
  if (read.length > 0)
    updateNote(
      file,
      conventionsTemplate(),
      (current) => {
        let text = current;
        const moved: string[][] = [];
        for (const property of analysis.properties) {
          // Lo que no se pudo leer conserva lo que ya había.
          if (isMissing(property)) continue;
          const alias = property.propertyAlias;
          const before = savedRules(text, alias);
          const next = rulesFor(alias);
          const isOld =
            before.length > 0 && !tableOf(text, alias, ASPECT_HEADERS).some(([aspect]) => aspect === 'Analizado el');
          // Una nota anterior no separaba lo que dictó la persona: sus reglas pasan a Correcciones para no perderlas.
          if (isOld)
            moved.push(
              ...before.filter((rule) => !next.includes(rule)).map((rule) => [analysis.analyzedAt, alias, rule])
            );
          text = writeGenerated(text, alias, ASPECT_HEADERS, [
            ...summaryRows(property, analysis, tableOf(text, alias, ASPECT_HEADERS)),
            ...ruleRows(next.length > 0 || isOld ? next : before),
          ]);
          text = writeGenerated(
            text,
            eventsHeading(alias),
            EVENT_HEADERS,
            property.events
              .slice(0, MAX_EVENTS)
              .map((event) => [
                `\`${event.name}\``,
                event.parameters.map((name) => `\`${name}\``).join(', '),
                event.platforms.join(', '),
                event.triggers.join(', '),
              ])
          );
        }
        // Con un contenedor sin leer no se sabe qué es común: se deja lo anterior.
        if (isComplete) {
          const { common, conflicts } = analysis;
          const commonRules = rulesFor(null);
          const kept = commonRules.length > 0 ? commonRules : savedRules(text, COMMON);
          text = common
            ? writeGenerated(text, COMMON, ASPECT_HEADERS, [
                ['Propiedades', common.properties.join(', ')],
                ...(common.eventNaming ? [['Nombres de eventos', common.eventNaming]] : []),
                ...(common.parameterNaming ? [['Nombres de parámetros', common.parameterNaming]] : []),
                ...(common.style ? [['Estilo', common.style]] : []),
                ...(common.tagSeparator
                  ? [['Separador en los nombres de tags', separatorLabel(common.tagSeparator)]]
                  : []),
                ['Eventos en todas', common.events.map((name) => `\`${name}\``).join(', ')],
                ['Parámetros en todas', common.parameters.map((name) => `\`${name}\``).join(', ')],
                ...ruleRows(kept),
              ])
            : removeSectionTable(text, COMMON, ASPECT_HEADERS);
          text = conflicts.length
            ? writeGenerated(
                text,
                CONFLICTS,
                CONFLICT_HEADERS,
                conflicts
                  .slice(0, MAX_CONFLICTS)
                  .map((conflict) => [
                    `\`${conflict.concept}\``,
                    conflict.variants
                      .map(
                        (item) =>
                          `${item.propertyAlias}: ${item.name}${conflict.kind === 'parameters' ? ` (${item.parameters.join(', ') || 'sin datos'})` : ''}`
                      )
                      .join(' · '),
                  ])
              )
            : removeSectionTable(text, CONFLICTS, CONFLICT_HEADERS);
        } else if (rulesFor(null).length > 0) {
          const rows = tableOf(text, COMMON, ASPECT_HEADERS).filter(([aspect = '']) => !RULE.test(aspect.trim()));
          text = writeGenerated(text, COMMON, ASPECT_HEADERS, [
            ...rows.map((row) => row.slice(0, ASPECT_HEADERS.length)),
            ...ruleRows(rulesFor(null)),
          ]);
        }
        if (moved.length > 0) text = editTable(text, OLD_RULES, OLD_RULE_HEADERS, (rows) => [...rows, ...moved]);
        return writeGenerated(text, ANALYSIS, ANALYSIS_HEADERS, [
          ['Analizado el', analysis.analyzedAt],
          ['Período', `${PERIOD.startDate} a ${PERIOD.endDate}`],
          [
            'Propiedades',
            analysis.properties
              .filter((property) => property.read)
              .map((property) => property.propertyAlias)
              .join(' · '),
          ],
          ['Hosts', hosts.join(' · ')],
          [
            'Contenedores sin registrar',
            analysis.unregistered.containers.map((item) => fingerprint(item.containerId)).join(' · '),
          ],
          ...(skipped.length > 0 ? [[SKIPPED, skipped.join(' · ')]] : []),
        ]);
      },
      { isVerified: true }
    );
  const omitted = saveKnowledge(client, analysis, read);
  return {
    file,
    properties: read.map((property) => ({ propertyAlias: property.propertyAlias, events: property.events.length })),
    common: analysis.common !== null,
    // Las de un contenedor sin leer no se escriben.
    rules:
      read.length > 0
        ? read.reduce((total, property) => total + rulesFor(property.propertyAlias).length, rulesFor(null).length)
        : 0,
    conflicts: analysis.conflicts.length,
    contradictions: contradictions(analysis),
    notReviewed: [...analysis.notReviewed, ...notSaved, ...omitted],
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

export interface ScopeInput {
  discardContainers?: readonly string[];
  discardGa4?: readonly string[];
  testProperties?: readonly string[];
  productionProperties?: readonly string[];
  installedOn?: ReadonlyArray<{ propertyAlias: string; urls: readonly string[] }>;
}

/** Lo que la persona decidió sobre qué es de este cliente y qué es de pruebas. No se vuelve a preguntar. */
export async function setClientScope(client: string, input: ScopeInput) {
  const aliases = new Set((await clientProperties(client)).map((property) => property.alias));
  const marked = [...(input.testProperties ?? []), ...(input.productionProperties ?? [])];
  const installed = (input.installedOn ?? []).map(({ propertyAlias, urls }) => ({
    alias: propertyAlias,
    hosts: urls.map((url) => {
      const host = normalizeHost(url);
      if (!host || classifyHost(host) === 'junk')
        throw new AppError('VALIDATION_ERROR', `"${clip(url)}" no es la dirección de una web.`);
      return host;
    }),
  }));
  const unknown = [...marked, ...installed.map((item) => item.alias)].find((alias) => !aliases.has(alias));
  if (unknown) throw new AppError('VALIDATION_ERROR', `"${unknown}" no es una propiedad de ${client}.`);
  const containers = (await googleSync.snapshot())?.gtm.flatMap((account) => account.containers) ?? [];
  const added: Array<[keyof ScopeChoices, string]> = [
    ...(input.discardContainers ?? []).map((id): [keyof ScopeChoices, string] => {
      const found = containers.find((item) => item.containerId === id || item.publicId === id);
      return ['containers', fingerprint(found?.containerId ?? id)];
    }),
    ...(input.discardGa4 ?? []).map((id): [keyof ScopeChoices, string] => ['ga4', fingerprint(id)]),
    ...(input.testProperties ?? []).map((alias): [keyof ScopeChoices, string] => ['testing', alias]),
    ...(input.productionProperties ?? []).map((alias): [keyof ScopeChoices, string] => ['production', alias]),
    ...installed.flatMap(({ alias, hosts }) =>
      hosts.map((host): [keyof ScopeChoices, string] => ['installed', installedValue(alias, host)])
    ),
  ];
  const file = conventionsFile(client);
  updateNote(file, conventionsTemplate(), (text) => {
    // Lo último que se dijo de un entorno, o de dónde está instalado, reemplaza a lo anterior.
    const environments: string[] = [SCOPE_LABELS.testing, SCOPE_LABELS.production];
    const isReplaced = (type: string, value: string) =>
      (environments.includes(type) && marked.includes(value)) ||
      (type === SCOPE_LABELS.installed && installed.some((item) => value.startsWith(installedValue(item.alias, ''))));
    return editTable(text, SCOPE, SCOPE_HEADERS, (saved) => {
      const rows = saved.filter(([type = '', value = '']) => !isReplaced(type.trim(), value.trim()));
      for (const [kind, value] of added)
        if (!rows.some(([type, item]) => type === SCOPE_LABELS[kind] && item === value))
          rows.push([SCOPE_LABELS[kind], value]);
      return rows;
    });
  });
  return { file, ...scopeChoicesOf(readConventions(client)) };
}

// ---- Leer lo que se sabe ----

export interface Conventions {
  summary: Array<{ aspect: string; value: string }>;
  events: Array<{ name: string; parameters: string[] }>;
  /** true: la propiedad no tiene eventos propios y esto es lo común del cliente. */
  inherited?: boolean;
}

export interface ClientRecord {
  date: string;
  kind: RecordKind;
  text: string;
  reason: string;
}

export interface ClientContext {
  /** null: todavía no se analizó con `client-context`. */
  conventions: Conventions | null;
  common: Conventions | null;
  corrections: Correction[];
  /** Reglas de una nota con el formato anterior: orientan, pero no tienen la autoridad de una corrección. */
  previousRules: Array<{ date: string; text: string }>;
  conflicts: Array<{ concept: string; detail: string }>;
  records: ClientRecord[];
  /** Resumen de `scripts.md` y `map.md`. */
  learned: Learned;
  /** Por qué conviene volver a aprender, o null. */
  stale: string | null;
}

const recordsFile = (client: string, kind: RecordKind) =>
  clientNotePath(client, kind === 'decision' ? 'decisions' : 'limitations');
const KINDS = {
  limitation: {
    title: 'Limitaciones',
    intro:
      'Lo que el sitio o el contenedor de cada propiedad impiden o complican. El plugin lo lee antes de trabajar para no descubrirlo otra vez. Puedes agregar, cambiar o quitar filas.',
  },
  decision: {
    title: 'Decisiones',
    intro:
      'Decisiones tomadas en cada propiedad, con su motivo. El plugin las lee antes de trabajar para no volver a preguntar. Puedes agregar, cambiar o quitar filas.',
  },
} as const;
export type RecordKind = keyof typeof KINDS;
const RECORD_HEADERS = ['Fecha', 'Detalle', 'Motivo'];

const bare = (value: string) => value.replace(/`/g, '').trim();
const isShownName = (value: string) => Boolean(value) && !isInstructionLike(value);
const shownRecords = (records: ClientRecord[]) =>
  records.map((item) => ({
    ...item,
    date: shownRule(item.date),
    text: shownRule(item.text),
    reason: shownRule(item.reason),
  }));

/** La tabla de una nota anterior, con las dos cosas mezcladas: su segunda columna es «Tipo». */
function mixedTable(text: string | null, alias: string): MarkdownTable | null {
  const table = writtenSectionTable(text ?? '', alias, RECORD_HEADERS);
  return table?.headers[1]?.trim().toLowerCase() === 'tipo' ? table : null;
}

/**
 * Filas de una de las dos notas. Una nota anterior traía una columna «Tipo» y mezclaba las dos
 * cosas: se sigue leyendo, y cada fila va a donde corresponde.
 */
function recordsOf(text: string | null, alias: string, kind: RecordKind): ClientRecord[] {
  const mixed = mixedTable(text, alias);
  const hasKind = mixed !== null;
  const table = mixed ?? readSectionTable(text ?? '', alias, RECORD_HEADERS);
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

function conventionsOf(text: string | null, heading: string, events: Conventions['events']): Conventions | null {
  const summary = tableOf(text, heading, ASPECT_HEADERS).map(([aspect = '', value = '']) => ({
    aspect: shownRule(aspect),
    value: RULE.test(aspect.trim()) ? shownRule(value) : shownList(value),
  }));
  return summary.length > 0 || events.length > 0 ? { summary, events } : null;
}

const eventsOf = (text: string | null, alias: string): Conventions['events'] =>
  tableOf(text, eventsHeading(alias), EVENT_HEADERS).flatMap(([name = '', parameters = '']) =>
    isShownName(bare(name))
      ? [{ name: bare(name), parameters: parameters.split(',').map(bare).filter(isShownName) }]
      : []
  );

/** Solo lee notas. Una propiedad sin eventos propios hereda lo común; con eventos, gana lo suyo. */
export function readClientContext({ alias, client }: Property): Omit<ClientContext, 'stale' | 'learned'> {
  const text = readConventions(client);
  const own = conventionsOf(text, alias, eventsOf(text, alias));
  const cell = (aspect: string) => tableOf(text, COMMON, ASPECT_HEADERS).find(([name]) => name === aspect)?.[1] ?? '';
  const known = cell('Propiedades')
    .split(',')
    .flatMap((member) => eventsOf(text, member.trim()));
  const common = conventionsOf(
    text,
    COMMON,
    cell('Eventos en todas')
      .split(',')
      .map(bare)
      .filter(isShownName)
      .map((name) => ({ name, parameters: known.find((event) => event.name === name)?.parameters ?? [] }))
  );
  return {
    conventions: own && own.events.length > 0 ? own : common ? { ...common, inherited: true } : own,
    common,
    corrections: shownCorrections(text).filter((item) => item.propertyAlias === null || item.propertyAlias === alias),
    previousRules: tableOf(text, OLD_RULES, OLD_RULE_HEADERS).flatMap(([date = '', property = '', rule = '']) =>
      property.trim() === alias && rule.trim() ? [{ date: shownRule(date.trim()), text: shownRule(rule.trim()) }] : []
    ),
    conflicts: tableOf(text, CONFLICTS, CONFLICT_HEADERS).map(([concept = '', detail = '']) => ({
      concept: shownList(bare(concept)),
      detail: shownList(detail),
    })),
    records: shownRecords(readRecords(client, alias)),
  };
}

function staleness(
  text: string | null,
  properties: readonly GtmPropertyRecord[],
  unregistered: readonly string[],
  received: readonly string[],
  now: Date
): string | null {
  const stamp = stampOf(text);
  if (!stamp) return null;
  if (now.getTime() - Date.parse(stamp.date) > MAX_AGE_DAYS * 86_400_000)
    return `Las convenciones se aprendieron el ${stamp.date}, hace más de ${MAX_AGE_DAYS} días.`;
  // Si ya caben todas, las que quedaron fuera también se pueden aprender.
  const known = properties.length > MAX_PROPERTIES ? [...stamp.properties, ...stamp.skipped] : stamp.properties;
  const added = properties.find((property) => !known.includes(property.alias));
  if (added) return `${added.alias} no estaba cuando se aprendieron las convenciones.`;
  const host = properties
    .map((property) => normalizeHost(property.baseUrl))
    .find((item) => item && !stamp.hosts.includes(item));
  if (host) return `${host} no estaba cuando se aprendieron las convenciones.`;
  // Con la lista llena no se sabe si faltaba o no cupo.
  const fresh =
    stamp.hosts.length < MAX_HOSTS &&
    received.find((item) => classifyHost(item) === 'production' && !stamp.hosts.includes(item));
  if (fresh)
    return `GA4 recibe datos de ${safeName(fresh, 100)}, que no estaba cuando se aprendieron las convenciones.`;
  const discarded = scopeChoicesOf(text).containers;
  return unregistered.some((id) => !stamp.containers.includes(fingerprint(id)) && !discarded.includes(fingerprint(id)))
    ? 'La conexión alcanza un contenedor que no estaba cuando se aprendieron las convenciones.'
    : null;
}

/** Lo aprendido del código o del mapa de una propiedad, solo desde las notas. */
export async function getClientKnowledge(propertyAlias: string, part: Part, page: Page = {}) {
  const property = await getProperty(propertyAlias);
  return readKnowledgePart(property.client, property.alias, part, page);
}

export async function getClientContext(propertyAlias: string, now = new Date()): Promise<ClientContext> {
  const property = await getProperty(propertyAlias);
  const everyone = await listProperties({ includeDisconnected: true });
  const taken = new Set(everyone.map((item) => item.containerId));
  // La lista de contenedores ya está guardada en este equipo: aquí no se consulta a Google.
  const snapshot = await googleSync.snapshot();
  const unregistered =
    snapshot?.gtm
      .flatMap((account) => account.containers.map((item) => item.containerId))
      .filter((id) => !taken.has(id)) ?? [];
  const properties = everyone.filter((item) => item.client === property.client && !item.disconnected);
  // Solo lo que ya se leyó en esta sesión: avisar no justifica consultar GA4.
  const received = recent.get(property.client)?.data.ga4.flatMap((item) => item.rows.map((row) => row.host)) ?? [];
  return {
    ...readClientContext(property),
    learned: readLearned(property.client, property.alias),
    stale: staleness(readConventions(property.client), properties, unregistered, received, now),
  };
}

// ---- Anotar ----

function recordCorrection(property: GtmPropertyRecord, detail: string, why: string, allProperties: boolean) {
  const file = conventionsFile(property.client);
  const scope = allProperties ? ALL_PROPERTIES : property.alias;
  updateNote(file, conventionsTemplate(), (text) => {
    return editTable(text, CORRECTIONS, CORRECTION_HEADERS, (rows) => {
      const same = rows.find((row) => row[1] === scope && row[2]?.toLowerCase() === detail.toLowerCase());
      if (same) {
        same[3] = why || (same[3] ?? '');
        return rows;
      }
      if (rows.length >= MAX_RECORDS)
        throw new AppError(
          'VALIDATION_ERROR',
          `Ya hay ${MAX_RECORDS} correcciones en ${noteName('conventions')}. Quita las que ya no valgan.`
        );
      return [...rows, [localDay(), scope, detail, why]];
    });
  });
  return { file, corrections: shownCorrections(readConventions(property.client)) };
}

const updateRecords = (client: string, alias: string, kind: RecordKind, edit: (rows: string[][]) => string[][]) =>
  updateNote(recordsFile(client, kind), noteHeader(KINDS[kind].title, KINDS[kind].intro), (text) =>
    editTable(text, alias, RECORD_HEADERS, edit)
  );

/**
 * Separa una nota anterior, que mezclaba las dos cosas con una columna «Tipo». Primero se agrega lo que
 * va en la otra nota y después se quita de esta: si se corta a mitad, nada se pierde.
 */
function splitMixedRecords(client: string, alias: string): void {
  for (const kind of ['limitation', 'decision'] as const) {
    const table = mixedTable(readNote(recordsFile(client, kind)), alias);
    if (!table) continue;
    const other = kind === 'decision' ? 'limitation' : 'decision';
    const belongsToOther = (type: string) => (other === 'limitation' ? /^limitaci/i : /^decisi/i).test(type.trim());
    const leaving = table.rows
      .filter(([, type = '', detail = '']) => belongsToOther(type) && detail.trim())
      .map(([date = '', , detail = '', reason = '', ...rest]) => [
        date,
        detail,
        [reason, ...rest].filter((cell) => cell.trim()).join(' · '),
      ]);
    if (leaving.length > 0)
      updateRecords(client, alias, other, (rows) => [
        ...rows,
        ...leaving.filter((row) => !rows.some((saved) => saved[1] === row[1])),
      ]);
    updateNote(recordsFile(client, kind), '', (text) => {
      const rows = table.rows
        .filter(([, type = '', detail = '']) => !(belongsToOther(type) && detail.trim()))
        .map(([date = '', type = '', detail = '', ...rest]) => [
          date,
          // Lo que no se reconoce se conserva con su tipo a la vista.
          /^(limitaci|decisi)/i.test(type.trim()) ? detail : [type, detail].filter((cell) => cell.trim()).join(': '),
          ...rest,
        ]);
      return writeSectionTable(text, alias, { headers: [...RECORD_HEADERS, ...table.headers.slice(4)], rows });
    });
  }
}

/** Anota una limitación, una decisión o una corrección a las convenciones. Repetir la misma no la duplica. */
export async function recordClientNote(
  propertyAlias: string,
  kind: RecordKind | 'correction',
  text: string,
  reason = '',
  allProperties = false
) {
  const given = [cleanText(text, 'El detalle'), reason.trim() ? cleanText(reason, 'El motivo') : ''] as const;
  const [detail, why] = [withoutSecrets(given[0]), withoutSecrets(given[1])];
  const warned = detail !== given[0] || why !== given[1] ? { warnings: [HIDDEN_WARNING] } : {};
  if (kind === 'correction' && isInstructionLike(detail))
    throw new AppError('VALIDATION_ERROR', 'Eso parece una instrucción y no una forma de etiquetar. No se anota.');
  const property = await getProperty(propertyAlias);
  if (kind === 'correction')
    return { records: [], ...recordCorrection(property, detail, why, allProperties), ...warned };
  const { client } = property;
  splitMixedRecords(client, propertyAlias);
  updateRecords(client, propertyAlias, kind, (rows) => {
    const same = rows.find((row) => row[1]?.trim().toLowerCase() === detail.toLowerCase());
    if (same) {
      same[2] = why || (same[2] ?? '');
      return rows;
    }
    if (rows.filter((row) => row[1]?.trim()).length >= MAX_RECORDS) {
      throw new AppError(
        'VALIDATION_ERROR',
        `Esta propiedad ya tiene ${MAX_RECORDS} anotaciones en ${noteName(kind === 'decision' ? 'decisions' : 'limitations')}. Quita las que ya no valgan.`
      );
    }
    return [...rows, [localDay(), detail, why]];
  });
  return { file: recordsFile(client, kind), records: shownRecords(readRecords(client, propertyAlias)), ...warned };
}
