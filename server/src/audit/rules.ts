/**
 * Reglas de la auditoría. Funciones puras: reciben el contenido de un contenedor y devuelven
 * hallazgos. Nunca leen ni escriben en GTM, y lo que no pueden comprobar lo marcan «por revisar».
 */
import type { tagmanager_v2 } from 'googleapis';
import { references, referencesOf, usedIn } from '../catalog/config-fingerprint.js';
import { compareVersions, sdkRelease } from '../config/sdk-release.js';
import type { Knowledge } from '../gtm/knowledge.js';
import { suggestPlatforms } from '../gtm/platform-suggestions.js';
import { fixedPersonalData, isPersonalName } from '../gtm/personal-data.js';
import { isBaseTag } from '../gtm/tagging-style-qa.js';
import { mapGtmParameters } from '../gtm/parameter-mapper.js';
import {
  readSdkEvents,
  canonicalTriggerType,
  extractSdkEventName,
  extractTagEventName,
  isSdkInstallTag,
} from '../gtm/tagging-style.js';
import { stripAgentPrefix } from '../gtm/attribution.js';
import { firesBeforeSdk } from '../gtm/event-tag-trigger.js';
import { isEventTagHtml } from '../gtm/mappers.js';
import { plain as plainText, sdkEventKeys } from '../gtm/sdk-action.js';
import { readSdkInstallation } from '../gtm/tracking-sdk-install.js';
import { levenshteinDistance } from '../lib/similarity.js';
import { validateCustomHTML } from '../security/validator.js';
import { localDay } from '../store/today.js';

type Version = tagmanager_v2.Schema$ContainerVersion;
type Tag = tagmanager_v2.Schema$Tag;
type Trigger = tagmanager_v2.Schema$Trigger;
type Parameter = tagmanager_v2.Schema$Parameter;

export type Severity = 'alta' | 'media' | 'baja';
export type Confidence = 'comprobado' | 'por revisar';
export type EntityKind = 'tag' | 'trigger' | 'variable' | 'contenedor' | 'evento';

export interface Finding {
  rule: string;
  severity: Severity;
  confidence: Confidence;
  entity: { kind: EntityKind; id: string | null; name: string };
  /** Todos los tags que comparten el problema, cuando no es solo el de `entity`. */
  tagIds?: string[];
  evidence: string;
  impact: string;
  fix: string;
}

export interface AuditContent {
  version: Version;
  knowledge: Knowledge | null;
  now?: Date;
}

/** Triggers que GTM trae de fábrica: no aparecen en la lista del contenedor. */
const BUILT_IN_TRIGGER_FROM = 2_147_479_000;
const PAGE_TYPES = new Set(['pageview', 'init', 'consentinit', 'domready', 'windowloaded']);
/** Variables integradas de uso común: si no están habilitadas, GTM no siempre las informa. */
const COMMON_BUILT_INS =
  /^(Page (URL|Hostname|Path)|Referrer|Event|Click (Element|Classes|ID|Target|URL|Text)|Form (Element|Classes|ID|Target|URL|Text)|Container (ID|Version)|Debug Mode|Environment Name|Random Number|HTML ID|Error (Message|URL|Line)|Scroll Depth .+|Video .+|Percent Visible|On-Screen Duration|(New|Old) History .+|History Source)$/;

const nameOf = (entity: { name?: string | null }, id?: string | null) =>
  stripAgentPrefix(entity.name ?? id ?? 'sin nombre');
const htmlOf = (tag: Tag) =>
  tag.type === 'html' ? (tag.parameter?.find((item) => item.key === 'html')?.value ?? '') : '';
const activeTags = (version: Version) => (version.tag ?? []).filter((tag) => tag.paused !== true);
const referencesIn = (value: unknown) => [...new Set(references(value))];
const listNames = (names: string[]) =>
  names
    .slice(0, 5)
    .map((name) => `«${name}»`)
    .join(', ') + (names.length > 5 ? ` y ${names.length - 5} más` : '');
const tagEntity = (tag: Tag): Finding['entity'] => ({
  kind: 'tag',
  id: tag.tagId ?? null,
  name: nameOf(tag, tag.tagId),
});
const idsOf = (tags: Tag[]) => [...new Set(tags.flatMap((tag) => tag.tagId ?? []))];
export const eventOf = (tag: Tag) => extractTagEventName(tag) ?? extractSdkEventName(tag);

/** Los eventos que registra un tag en el SDK, con el que envía cada uno si vence. */
export const sdkEventNames = (tag: Tag): string[] =>
  readSdkEvents(tag).flatMap(({ name, config }) => {
    const otherwise = (config?.otherwise as { name?: unknown } | undefined)?.name;
    return typeof otherwise === 'string' ? [name, otherwise] : [name];
  });

/** Todos los eventos que dejaría de medir un tag al faltar, no solo el principal. */
export const eventNamesOf = (tag: Tag): string[] => {
  const main = eventOf(tag);
  return [...new Set([...(main ? [main] : []), ...sdkEventNames(tag)])];
};

function flatten(parameters: Parameter[] | undefined): Parameter[] {
  return (parameters ?? []).flatMap((item) => [item, ...flatten(item.list), ...flatten(item.map)]);
}

/** Reemplaza en un tag las variables constantes: un ID suele estar en una de ellas. */
function constantsIn(version: Version): (tag: Tag) => Tag {
  const constants = new Map(
    (version.variable ?? [])
      .filter((item) => item.type === 'c')
      .map((item) => [item.name, item.parameter?.find((parameter) => parameter.key === 'value')?.value])
  );
  const walk = (item: Parameter): Parameter => ({
    ...item,
    ...(item.value
      ? { value: item.value.replace(/\{\{([^{}]+)\}\}/g, (match, name: string) => constants.get(name) ?? match) }
      : {}),
    ...(item.list ? { list: item.list.map(walk) } : {}),
    ...(item.map ? { map: item.map.map(walk) } : {}),
  });
  return (tag) => ({ ...tag, parameter: tag.parameter?.map(walk) });
}

/** Destinos que carga un tag base. Si el ID sale de una variable, la variable lo identifica. */
function baseDestinations(version: Version, tag: Tag): string[] {
  const variableIds = flatten(tag.parameter).filter(
    (item) => /^(tagId|measurementId)$/.test(item.key ?? '') && item.value?.includes('{{')
  );
  const html = htmlOf(tag);
  // Un HTML que solo menciona un ID de Google (`send_to`, por ejemplo) no carga ese destino.
  const loads = ({ platform, platformId }: { platform: string; platformId: string }) =>
    !html ||
    !['ga4', 'google_ads', 'floodlight'].includes(platform) ||
    new RegExp(`(gtag/js\\?id=|['"]config['"]\\s*,\\s*['"])${platformId}`).test(html);
  return [
    ...suggestPlatforms([tag], version.customTemplate ?? [])
      .filter(loads)
      .map((item) => `${item.platform} ${item.platformId}`),
    ...variableIds.map((item) => item.value!),
  ];
}

function firesOnEveryPage(version: Version, tag: Tag): boolean {
  return (tag.firingTriggerId ?? []).some((id) => {
    if (Number(id) >= BUILT_IN_TRIGGER_FROM) return true;
    const trigger = version.trigger?.find((item) => item.triggerId === id);
    return trigger !== undefined && PAGE_TYPES.has(canonicalTriggerType(trigger.type)) && !trigger.filter?.length;
  });
}

/** Si dos tags se activan juntos con seguridad. Con excepciones distintas no se puede afirmar. */
const isBase = (version: Version, tag: Tag) =>
  ((['googtag', 'gaawc'].includes(tag.type ?? '') || (tag.type === 'html' && !isSdkInstallTag(tag))) &&
    !eventOf(tag)) ||
  isBaseTag(tag, { onPageLoad: firesOnEveryPage(version, tag) });

/** Los tags base de un contenedor. Se arma una vez: buscar en todos por cada evento tardaba minutos en uno grande. */
export function basesOf(version: Version) {
  const resolve = constantsIn(version);
  const bases = activeTags(version).flatMap((tag) => {
    const isSdk = isSdkInstallTag(tag);
    if (!isSdk && !isBase(version, tag)) return [];
    return [{ tag, isSdk, destinations: isSdk ? [] : baseDestinations(version, resolve(tag)) }];
  });
  return {
    has: (tag: Tag): boolean => bases.some((base) => base.tag === tag),
    /** Los que cargan alguno de los destinos de `tags`. Un evento del SDK no declara el suyo: cuentan todos. */
    for(tags: Tag[]): Tag[] {
      const usesSdk = tags.some((tag) => extractSdkEventName(tag));
      const sent = JSON.stringify(tags.map(resolve));
      return bases
        .filter(
          ({ isSdk, destinations }) =>
            usesSdk || (!isSdk && destinations.some((destination) => sent.includes(destination.replace(/^\w+ /, ''))))
        )
        .map(({ tag }) => tag);
    },
  };
}

export const basesFor = (version: Version, tags: Tag[]): Tag[] => basesOf(version).for(tags);

function fireTogether(version: Version, a: Tag, b: Tag): boolean {
  if (String([...(a.blockingTriggerId ?? [])].sort()) !== String([...(b.blockingTriggerId ?? [])].sort())) return false;
  return (
    (a.firingTriggerId ?? []).some((id) => b.firingTriggerId?.includes(id)) ||
    (firesOnEveryPage(version, a) && firesOnEveryPage(version, b))
  );
}

function groupBy<T>(items: T[], keyOf: (item: T) => string[]): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) for (const key of new Set(keyOf(item))) groups.set(key, [...(groups.get(key) ?? []), item]);
  return groups;
}

/** Solo es duplicado el mismo ID de destino dos veces. El mismo evento a destinos distintos es normal. */
function duplicateDestinations({ version }: AuditContent): Finding[] {
  const findings: Finding[] = [];
  const report = (rule: string, tags: Tag[], what: string, impact: string) => {
    const together = tags.some((tag, i) => tags.slice(i + 1).some((other) => fireTogether(version, tag, other)));
    findings.push({
      rule,
      severity: together ? 'alta' : 'media',
      confidence: together ? 'comprobado' : 'por revisar',
      entity: tagEntity(tags[0]!),
      tagIds: idsOf(tags),
      evidence: `${what} en ${listNames(tags.map((tag) => nameOf(tag)))}.${together ? '' : ' Tienen triggers distintos: puede que nunca coincidan.'}`,
      impact,
      fix: 'Deja un solo tag para ese destino o separa sus triggers para que no coincidan.',
    });
  };
  const tags = activeTags(version).map(constantsIn(version));
  const bases = tags.filter((tag) => isBase(version, tag));
  for (const [key, group] of groupBy(bases, (tag) => baseDestinations(version, tag))) {
    if (group.length > 1)
      report(
        'destino-duplicado',
        group,
        `El destino ${key} se carga ${group.length} veces`,
        'Las visitas y los eventos automáticos pueden contarse más de una vez.'
      );
  }
  const events = tags.filter((tag) => tag.type !== 'html' && extractTagEventName(tag));
  const destination = (tag: Tag) =>
    flatten(tag.parameter)
      .filter(
        (item) =>
          /^(measurementId(Override)?|tagId|conversionId|conversionLabel|pixelId|pixel_id|pixelCode|pixel_code|partnerId|uetTagId|ti)$/i.test(
            item.key ?? ''
          ) && item.value
      )
      .map((item) => item.value)
      .sort()
      .join('|');
  for (const [, group] of groupBy(events, (tag) => [
    JSON.stringify([tag.type, extractTagEventName(tag), destination(tag)]),
  ])) {
    const together = group.filter((tag) => group.some((other) => other !== tag && fireTogether(version, tag, other)));
    if (together.length > 1) {
      report(
        'evento-duplicado',
        together,
        `El evento «${extractTagEventName(together[0]!)}» se envía ${together.length} veces al mismo destino`,
        'Ese evento se cuenta más de una vez.'
      );
    }
  }
  const sdkTags = tags.filter((tag) => !isSdkInstallTag(tag));
  for (const [, group] of groupBy(sdkTags, sdkEventKeys)) {
    if (group.length > 1)
      report(
        'evento-duplicado',
        group,
        `El evento «${extractSdkEventName(group[0]!)}» se registra ${group.length} veces sobre el mismo elemento y ruta`,
        'Ese evento se cuenta más de una vez.'
      );
  }
  return findings;
}

function unusedAndInactive({ version, now = new Date() }: AuditContent): Finding[] {
  const findings: Finding[] = [];
  const sequenced = new Set(
    (version.tag ?? []).flatMap((tag) =>
      [...(tag.setupTag ?? []), ...(tag.teardownTag ?? [])].map((item) => item.tagName)
    )
  );
  for (const tag of version.tag ?? []) {
    if (tag.paused === true) {
      findings.push({
        rule: 'tag-en-pausa',
        severity: 'baja',
        confidence: 'comprobado',
        entity: tagEntity(tag),
        evidence: 'Está en pausa.',
        impact: 'No envía datos.',
        fix: 'Actívalo si todavía hace falta, o elimínalo.',
      });
    } else if (!tag.firingTriggerId?.length && !sequenced.has(tag.name ?? '')) {
      findings.push({
        rule: 'tag-sin-trigger',
        severity: 'media',
        confidence: 'comprobado',
        entity: tagEntity(tag),
        evidence: 'No tiene trigger y ningún otro tag lo llama.',
        impact: 'Nunca se activa.',
        fix: 'Asígnale un trigger o elimínalo.',
      });
    } else if (tag.scheduleEndMs && Number(tag.scheduleEndMs) < now.getTime()) {
      findings.push({
        rule: 'tag-vencido',
        severity: 'baja',
        confidence: 'comprobado',
        entity: tagEntity(tag),
        evidence: `Su programación terminó el ${localDay(new Date(Number(tag.scheduleEndMs)))}.`,
        impact: 'Ya no se activa.',
        fix: 'Extiende la programación o elimina el tag.',
      });
    }
  }
  const used = usedIn(version);
  const unusedTriggers = (version.trigger ?? []).filter((trigger) => !used.triggers.has(trigger.triggerId ?? ''));
  const unusedVariables = (version.variable ?? []).filter((variable) => !used.variables.has(variable.name ?? ''));
  for (const [kind, unused] of [
    ['trigger', unusedTriggers],
    ['variable', unusedVariables],
  ] as const) {
    for (const entity of unused) {
      findings.push({
        rule: `${kind}-sin-uso`,
        severity: 'baja',
        confidence: 'comprobado',
        entity: {
          kind,
          id: ('triggerId' in entity ? entity.triggerId : (entity as tagmanager_v2.Schema$Variable).variableId) ?? null,
          name: nameOf(entity),
        },
        evidence: 'Nada en el contenedor lo usa.',
        impact: 'No afecta la medición, pero dificulta el mantenimiento.',
        fix: 'Elimínalo si ya no hace falta.',
      });
    }
  }
  return findings;
}

function brokenReferences({ version }: AuditContent): Finding[] {
  const findings: Finding[] = [];
  const variables = new Set(
    [...(version.variable ?? []), ...(version.builtInVariable ?? [])].map((item) => item.name ?? '')
  );
  const triggerIds = new Set((version.trigger ?? []).map((trigger) => trigger.triggerId));
  const tagNames = new Set((version.tag ?? []).map((tag) => tag.name));
  const isKnown = (name: string) => variables.has(name) || name.startsWith('_');
  const check = (entity: Finding['entity'], raw: Tag | Trigger | tagmanager_v2.Schema$Variable, isActive: boolean) => {
    const missing = [...new Set(referencesOf(raw))].filter((name) => !isKnown(name));
    const [uncertain, broken] = [
      missing.filter((name) => COMMON_BUILT_INS.test(name)),
      missing.filter((name) => !COMMON_BUILT_INS.test(name)),
    ];
    for (const [names, confidence] of [
      [broken, 'comprobado'],
      [uncertain, 'por revisar'],
    ] as const) {
      if (names.length === 0) continue;
      findings.push({
        rule: 'referencia-rota',
        severity: confidence === 'comprobado' && isActive ? 'alta' : 'baja',
        confidence,
        entity,
        evidence:
          confidence === 'comprobado'
            ? `Usa variables que no existen: ${listNames(names)}.`
            : `Usa variables integradas que no figuran como habilitadas: ${listNames(names)}.`,
        impact: 'El valor puede llegar vacío o la condición no cumplirse.',
        fix: 'Crea o habilita la variable, o quita la referencia.',
      });
    }
  };
  for (const tag of version.tag ?? []) {
    check(tagEntity(tag), tag, tag.paused !== true);
    const lost = [...(tag.firingTriggerId ?? []), ...(tag.blockingTriggerId ?? [])].filter(
      (id) => !triggerIds.has(id) && !(Number(id) >= BUILT_IN_TRIGGER_FROM)
    );
    const lostTags = [...(tag.setupTag ?? []), ...(tag.teardownTag ?? [])]
      .map((item) => item.tagName ?? '')
      .filter((name) => !tagNames.has(name));
    if (lost.length > 0 || lostTags.length > 0) {
      findings.push({
        rule: 'referencia-rota',
        severity: tag.paused === true ? 'baja' : 'alta',
        confidence: 'comprobado',
        entity: tagEntity(tag),
        evidence: [
          ...(lost.length > 0 ? [`Usa triggers que no existen: ${lost.join(', ')}.`] : []),
          ...(lostTags.length > 0 ? [`Depende de tags que no existen: ${listNames(lostTags)}.`] : []),
        ].join(' '),
        impact: 'Puede no activarse cuando se espera.',
        fix: 'Asígnale un trigger o un tag que exista.',
      });
    }
  }
  for (const trigger of version.trigger ?? [])
    check({ kind: 'trigger', id: trigger.triggerId ?? null, name: nameOf(trigger) }, trigger, true);
  for (const variable of version.variable ?? [])
    check({ kind: 'variable', id: variable.variableId ?? null, name: nameOf(variable) }, variable, true);
  return findings;
}

/** Un error al escribir, no otro nombre: `lead` y `load`, o `step_1` y `step_2`, son eventos distintos. */
function looksMistyped(name: string, known: string): boolean {
  const withoutNumbers = (text: string) => text.replace(/\d+/g, '#');
  if (withoutNumbers(name) === withoutNumbers(known)) return false;
  const length = Math.max(name.length, known.length);
  return length >= 6 && levenshteinDistance(known, name) <= (length < 10 ? 1 : 2);
}

const plain = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');

function names({ version, knowledge }: AuditContent): Finding[] {
  const findings: Finding[] = [];
  const events = activeTags(version).flatMap((tag) => {
    const name = tag.type === 'gaawe' ? extractTagEventName(tag) : extractSdkEventName(tag);
    return name ? [{ tag, name }] : [];
  });
  for (const [, group] of groupBy(events, ({ name }) => [plain(name)])) {
    const spellings = [...new Set(group.map((item) => item.name))];
    if (spellings.length < 2) continue;
    findings.push({
      rule: 'nombre-incoherente',
      severity: 'media',
      confidence: 'comprobado',
      entity: { kind: 'evento', id: null, name: spellings[0]! },
      tagIds: idsOf(group.map((item) => item.tag)),
      evidence: `El mismo evento se escribe de varias formas: ${listNames(spellings)}.`,
      impact: 'GA4 los trata como eventos distintos y los informes quedan divididos.',
      fix: 'Usa un solo nombre en todos los tags.',
    });
  }
  const known = knowledge?.events.map((event) => event.name) ?? [];
  if (known.length === 0) return findings;
  for (const [name, group] of groupBy(events, (item) => [item.name])) {
    if (known.includes(name)) continue;
    const intended =
      known.find((other) => plain(other) === plain(name)) ?? known.find((other) => looksMistyped(name, other));
    findings.push({
      rule: intended ? 'nombre-incoherente' : 'evento-fuera-de-knowledge',
      severity: intended ? 'media' : 'baja',
      confidence: 'por revisar',
      entity: { kind: 'evento', id: group[0]!.tag.tagId ?? null, name },
      tagIds: idsOf(group.map((item) => item.tag)),
      evidence: intended ? `No está en Knowledge y se parece a «${intended}».` : 'No está en Knowledge.',
      impact: intended
        ? 'Si es el mismo evento, sus datos quedan divididos.'
        : 'El equipo no tiene una definición común de este evento.',
      fix: intended
        ? `Usa «${intended}» o agrega este nombre a Knowledge si es otro evento.`
        : 'Agrégalo a Knowledge con su descripción.',
    });
  }
  return findings;
}

/** El código de una variable de JavaScript, con los mismos patrones que el de un tag. */
function customJavaScript({ version }: AuditContent): Finding[] {
  return (version.variable ?? []).flatMap((variable) => {
    const code = variable.type === 'jsm' ? variable.parameter?.find((item) => item.key === 'javascript')?.value : null;
    if (!code) return [];
    const { errors, warnings } = validateCustomHTML(`<script>(${code.trim().replace(/;$/, '')}\n)</script>`, {
      es5: false,
    });
    const entity: Finding['entity'] = { kind: 'variable', id: variable.variableId ?? null, name: nameOf(variable) };
    return [
      ...(warnings.length > 0
        ? [
            {
              rule: 'javascript-riesgoso',
              severity: 'alta',
              confidence: 'comprobado',
              entity,
              evidence: `Usa código riesgoso: ${warnings.map((warning) => warning.split(': ').slice(1).join(': ')).join(', ')}.`,
              impact: 'Puede ejecutar contenido no confiable o romper la página.',
              fix: 'Reescríbela sin ese patrón o usa un tipo de variable de GTM.',
            } satisfies Finding,
          ]
        : []),
      ...(errors.length > 0
        ? [
            {
              rule: 'javascript-riesgoso',
              severity: 'media',
              confidence: 'por revisar',
              entity,
              evidence: 'El código no se pudo interpretar como JavaScript.',
              impact: 'Si tiene un error, la variable llega vacía.',
              fix: 'Revísalo en la vista previa de GTM.',
            } satisfies Finding,
          ]
        : []),
    ];
  });
}

function customHtml({ version }: AuditContent): Finding[] {
  return activeTags(version).flatMap((tag) => {
    const html = htmlOf(tag);
    if (!html) return [];
    const findings: Finding[] = [];
    const add = (severity: Severity, confidence: Confidence, evidence: string, impact: string, fix: string) =>
      findings.push({ rule: 'html-riesgoso', severity, confidence, entity: tagEntity(tag), evidence, impact, fix });
    const { errors, warnings: all } = validateCustomHTML(html, { es5: false });
    // Lo que carga sin cifrar tiene su propio hallazgo.
    const warnings = all.filter((warning) => !warning.endsWith('sin https'));
    if (warnings.length > 0) {
      const patterns = warnings.map((warning) => warning.split(': ').slice(1).join(': ')).join(', ');
      add(
        'alta',
        'comprobado',
        `Usa código riesgoso: ${patterns}.`,
        'Puede ejecutar contenido no confiable o romper la página.',
        'Reescríbelo sin ese patrón o usa una plantilla oficial.'
      );
    }
    if (errors.length > 0)
      add(
        'media',
        'por revisar',
        'El código no se pudo interpretar como JavaScript.',
        'Si tiene un error, el tag no funciona.',
        'Revísalo en la vista previa de GTM.'
      );
    if (/\bsrc\s*=\s*["']?http:\/\//i.test(html))
      add(
        'media',
        'comprobado',
        'Carga un archivo por HTTP, sin cifrar.',
        'El navegador lo bloquea en sitios HTTPS.',
        'Usa la dirección HTTPS.'
      );
    return findings;
  });
}

/** «DLV - user_email» → «user_email». */
const lastPart = (name: string) => name.split(/[\s.:-]+/).at(-1) ?? '';

function personalData({ version }: AuditContent): Finding[] {
  return activeTags(version).flatMap((tag) => {
    const suspicious = new Set<string>();
    for (const parameter of mapGtmParameters(tag.parameter))
      if (parameter.source && isPersonalName(parameter.name)) suspicious.add(parameter.name);
    for (const map of flatten(tag.parameter).filter((item) => item.map)) {
      const name = map.map!.find((item) => ['parameter', 'name', 'key'].includes(item.key ?? ''))?.value ?? '';
      if (isPersonalName(name)) suspicious.add(name);
    }
    for (const name of referencesIn(tag.parameter)) if (isPersonalName(lastPart(name))) suspicious.add(name);
    const literal = fixedPersonalData(tag).map(plainText);
    if (suspicious.size === 0 && literal.length === 0) return [];
    return [
      {
        rule: 'datos-personales',
        severity: 'alta',
        confidence: literal.length > 0 ? 'comprobado' : 'por revisar',
        entity: tagEntity(tag),
        evidence:
          literal.length > 0
            ? `Tiene un dato personal escrito como valor fijo en: ${listNames(literal)}.`
            : `Envía campos que suelen ser datos personales: ${listNames([...suspicious])}.`,
        impact: 'Las plataformas pueden prohibir recibir datos personales sin cifrar, y puede requerir consentimiento.',
        fix: 'Confirma qué valor llega. Si identifica a una persona, quítalo o envíalo como la plataforma lo exige.',
      } satisfies Finding,
    ];
  });
}

/** Tags de Google con comprobación de consentimiento propia. */
const GOOGLE_TYPES = new Set(['googtag', 'gaawc', 'gaawe', 'awct', 'sp', 'flc', 'fls', 'gclidw', 'awud']);

function consent({ version }: AuditContent): Finding[] {
  const tags = activeTags(version).filter((tag) => !isSdkInstallTag(tag));
  const sends = tags.filter(
    (tag) =>
      GOOGLE_TYPES.has(tag.type ?? '') ||
      suggestPlatforms([tag]).length > 0 ||
      tag.type === 'baut' ||
      tag.type?.startsWith('cvt_')
  );
  if (sends.length === 0) return [];
  const container: Finding['entity'] = {
    kind: 'contenedor',
    id: version.containerId ?? null,
    name: version.container?.publicId ?? 'Contenedor',
  };
  const findings: Finding[] = [];
  const definesConsent = (tag: Tag) =>
    (tag.firingTriggerId ?? []).some(
      (id) =>
        id === '2147479572' ||
        canonicalTriggerType(version.trigger?.find((item: Trigger) => item.triggerId === id)?.type) === 'consentinit'
    );
  // Lo que se activa al definir el consentimiento es el propio aviso de cookies: no lo espera.
  const unset = sends.filter(
    (tag) =>
      !definesConsent(tag) &&
      !GOOGLE_TYPES.has(tag.type ?? '') &&
      (!tag.consentSettings?.consentStatus || /^not_?set$/i.test(tag.consentSettings.consentStatus))
  );
  if (unset.length > 0) {
    findings.push({
      rule: 'consentimiento-sin-configurar',
      severity: 'media',
      confidence: 'por revisar',
      entity: container,
      tagIds: idsOf(unset),
      evidence: `${unset.length} tag(s) de plataformas no indican si necesitan consentimiento: ${listNames(unset.map((tag) => nameOf(tag)))}.`,
      impact: 'Podrían activarse antes de que la persona acepte.',
      fix: 'Define en cada una qué consentimiento necesita, según el aviso de privacidad del sitio.',
    });
  }
  const setsDefault = tags.some(
    (tag) =>
      // `update` cambia lo que eligió la persona; no es el valor inicial.
      /['"]consent['"]\s*,\s*['"]default['"]/.test(htmlOf(tag)) ||
      flatten(tag.parameter).some(
        (item) => item.key !== 'html' && /(ad|analytics)_storage/.test(`${item.key} ${item.value}`)
      )
  );
  if (!setsDefault && !tags.some(definesConsent)) {
    findings.push({
      rule: 'consentimiento-sin-valor-inicial',
      severity: 'media',
      confidence: 'por revisar',
      entity: container,
      evidence:
        'Ningún tag del contenedor define el consentimiento inicial. Puede definirse en el sitio o en otro contenedor.',
      impact: 'Sin un valor inicial, los tags de Google actúan como si hubiera permiso.',
      fix: 'Confirma dónde se define. Si no existe, agrégalo antes que los demás tags.',
    });
  }
  return findings;
}

function trackingSdk({ version }: AuditContent): Finding[] {
  const tags = activeTags(version);
  const installed = tags.filter(isSdkInstallTag);
  const events = tags.filter((tag) => extractSdkEventName(tag));
  const add = (
    severity: Severity,
    confidence: Confidence,
    tag: Tag,
    evidence: string,
    impact: string,
    fix: string,
    shared: Tag[] = [tag]
  ): Finding[] => [
    { rule: 'sdk', severity, confidence, entity: tagEntity(tag), tagIds: idsOf(shared), evidence, impact, fix },
  ];
  if (installed.length > 1) {
    return add(
      'alta',
      'comprobado',
      installed[0]!,
      `Hay ${installed.length} tags que cargan el SDK.`,
      'El segundo se ignora y no se sabe cuál versión queda activa.',
      'Deja uno solo.',
      installed
    );
  }
  if (installed.length === 0) {
    if (events.length === 0) return [];
    return add(
      'alta',
      'por revisar',
      events[0]!,
      `${events.length} evento(s) usan el SDK y este contenedor no lo carga.`,
      'Si el sitio no lo carga por otro medio, esos eventos no se envían.',
      'Instala el SDK o confirma que el sitio lo carga.',
      events
    );
  }
  const source = readSdkInstallation(installed);
  if (source.state === 'current') return [];
  if (!source.url) {
    return add(
      'media',
      'por revisar',
      installed[0]!,
      'Parece el tag del SDK, pero no se reconoce de dónde lo carga.',
      'No se puede saber si el SDK llega al sitio.',
      'Revisa su código o vuelve a instalar el SDK.'
    );
  }
  if (source.version === sdkRelease().version) {
    return add(
      'media',
      'comprobado',
      installed[0]!,
      'Carga la versión actual del SDK sin comprobar que el archivo sea el original.',
      'Si alguien cambia ese archivo, el sitio lo ejecuta igual.',
      'Actualiza el SDK: vuelve a escribir el tag con esa comprobación.'
    );
  }
  // Uno más nuevo que el del plugin no se corrige bajándolo.
  if (source.version && compareVersions(source.version, sdkRelease().version) >= 0) return [];
  return source.state === 'other-version'
    ? add(
        'baja',
        'comprobado',
        installed[0]!,
        `Usa la versión ${source.version} del SDK.`,
        'Sigue funcionando, sin las últimas mejoras.',
        'Actualízalo cuando prepares la próxima versión.'
      )
    : add(
        'baja',
        'comprobado',
        installed[0]!,
        'Carga el SDK desde otra dirección.',
        'Depende de que ese servidor siga activo: no lo apagues.',
        'Migra este sitio a jsDelivr cuando te convenga.'
      );
}

function eventsBeforeSdk({ version }: AuditContent): Finding[] {
  const typeOf = (id: string) => version.trigger?.find((trigger) => trigger.triggerId === id)?.type;
  return activeTags(version)
    .filter(
      (tag) => isEventTagHtml(htmlOf(tag)) && (tag.firingTriggerId ?? []).some((id) => firesBeforeSdk(id, typeOf(id)))
    )
    .map((tag) => ({
      rule: 'sdk',
      severity: 'alta',
      confidence: 'comprobado',
      entity: tagEntity(tag),
      tagIds: idsOf([tag]),
      evidence: 'Registra eventos en el SDK y se activa al iniciar la página.',
      impact: 'Puede ejecutarse antes que el SDK: falla y el evento no se mide.',
      fix: 'Cambia su trigger por Page View, Dom Ready o uno de interacción.',
    }));
}

const RULES = [
  duplicateDestinations,
  brokenReferences,
  trackingSdk,
  eventsBeforeSdk,
  customHtml,
  customJavaScript,
  personalData,
  consent,
  names,
  unusedAndInactive,
];
const RANK: Record<Severity, number> = { alta: 0, media: 1, baja: 2 };

export const sortFindings = (findings: Finding[]) =>
  [...findings].sort(
    (a, b) =>
      RANK[a.severity] - RANK[b.severity] ||
      Number(a.confidence === 'por revisar') - Number(b.confidence === 'por revisar')
  );

export const runRules = (content: AuditContent): Finding[] => sortFindings(RULES.flatMap((rule) => rule(content)));

export const findingKey = (finding: Finding) =>
  JSON.stringify([finding.rule, finding.entity.kind, finding.entity.id, finding.entity.name, finding.evidence]);
