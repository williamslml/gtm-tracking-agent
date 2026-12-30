/**
 * El mapa de un cliente: qué acción dispara cada envío, con qué nombre y datos llega a cada
 * plataforma, cómo se detecta, y cómo se reparten el trabajo los contenedores. Solo se informa lo que
 * dice la versión publicada: lo que no dice queda como «sin dato».
 */
import type { tagmanager_v2 } from 'googleapis';
import { groupedTriggerIds, references } from '../catalog/config-fingerprint.js';
import { platformLabel } from '../catalog/query.js';
import { cleanName, type ScriptProfile } from './code-style.js';
import { rowName } from './parameter-mapper.js';
import { describeSdkAction, exact, plain } from './sdk-action.js';
import { safeName, tally } from './style.js';
import {
  canonicalTriggerType,
  extractSdkEventName,
  extractTagEventName,
  isSdkInstallTag,
  readSdkEvent,
  UNREADABLE,
  type SdkConfig,
} from './tagging-style.js';

type Tag = tagmanager_v2.Schema$Tag;
type Trigger = tagmanager_v2.Schema$Trigger;
type Version = tagmanager_v2.Schema$ContainerVersion;

export interface MapInput {
  propertyAlias: string;
  version: Version;
  scripts: readonly ScriptProfile[];
  /** Webs de la propiedad: entre contenedores solo puede repetirse lo que comparte alguna. */
  hosts: readonly string[];
}

export interface MapRow {
  propertyAlias: string;
  tag: string;
  /** Qué la dispara, con sus condiciones y excepciones. */
  action: string;
  platform: string;
  event: string;
  data: string[];
  conversion: 'sí' | 'no' | 'sin dato';
  consent: string;
  /** Cómo se detecta la acción y con qué se envía. */
  detection: string;
}

export interface Relation {
  event: string;
  /** Contenedores que generan el evento; vacío si lo genera el código del sitio. */
  definedBy: string[];
  sentBy: string[];
}

export interface Duplicate {
  event: string;
  platform: string;
  tags: string[];
}

export interface ClientMap {
  rows: MapRow[];
  /** Resumen de triggers y variables de cada propiedad. */
  pieces: Record<string, Array<[string, string]>>;
  relations: Relation[];
  duplicates: Duplicate[];
}

const valueOf = (item: { parameter?: tagmanager_v2.Schema$Parameter[] }, key: string) =>
  item.parameter?.find((parameter) => parameter.key === key)?.value ?? '';

/** Nombres de los datos que envía un tag: las filas de sus tablas y, en un evento del SDK, las claves de su lista. */
export function parameterNamesOf(tag: Tag | undefined): string[] {
  const names = (tag?.parameter ?? []).flatMap((parameter) => {
    if (parameter.type === 'list') return (parameter.list ?? []).flatMap((row) => rowName(row) ?? []);
    if (parameter.key === 'html')
      return [...(parameter.value ?? '').matchAll(/["']?\bkey["']?\s*:\s*['"]([\w.-]{1,60})['"]/g)].map(
        (match) => match[1]!
      );
    return [];
  });
  return [...new Set(names.map((name) => safeName(name, 60)))].filter(Boolean);
}

/** Triggers que trae GTM y no están en la lista del contenedor. */
const BUILT_IN_TRIGGERS: Record<string, string> = {
  '2147479553': 'todas las páginas',
  '2147479573': 'al iniciar la página',
  '2147479572': 'al iniciar el consentimiento',
};

const TRIGGER_LABELS: Record<string, string> = {
  click: 'clic',
  linkclick: 'clic en un enlace',
  formsubmission: 'envío de formulario',
  elementvisibility: 'elemento visible',
  scrolldepth: 'desplazamiento',
  historychange: 'cambio de historial',
  timer: 'temporizador',
  youtubevideo: 'video de YouTube',
  jserror: 'error de JavaScript',
  pageview: 'vista de página',
  domready: 'página interpretada',
  windowloaded: 'página cargada',
  init: 'inicialización',
  consentinit: 'inicialización del consentimiento',
  customevent: 'evento de la capa de datos',
  triggergroup: 'grupo de triggers',
};
const PAGE_TYPES = new Set(['pageview', 'domready', 'windowloaded', 'init', 'consentinit']);

const OPERATORS: Record<string, string> = {
  equals: 'es',
  contains: 'contiene',
  startswith: 'empieza con',
  endswith: 'termina en',
  matchregex: 'coincide con la expresión',
  cssselector: 'coincide con el selector',
  urlmatches: 'coincide con la dirección',
  greater: 'es mayor que',
  greaterorequals: 'es mayor o igual que',
  less: 'es menor que',
  lessorequals: 'es menor o igual que',
};

const labelOf = (trigger: Trigger) =>
  TRIGGER_LABELS[canonicalTriggerType(trigger.type)] ?? `otro (${safeName(trigger.type ?? 'sin tipo', 30)})`;

const conditionsOf = (trigger: Trigger) => [
  ...(trigger.filter ?? []),
  ...(trigger.customEventFilter ?? []),
  ...(trigger.autoEventFilter ?? []),
];

/** El nombre del evento de la capa de datos que escucha un trigger, si está escrito tal cual. */
function listenedEvent(trigger: Trigger): string | null {
  if (canonicalTriggerType(trigger.type) !== 'customevent') return null;
  const found = (trigger.customEventFilter ?? []).find(
    (condition) => valueOf(condition, 'arg0') === '{{_event}}' && canonicalTriggerType(condition.type) === 'equals'
  );
  return found ? cleanName(valueOf(found, 'arg1'), 60) || null : null;
}

function describeConditions(trigger: Trigger): string {
  return conditionsOf(trigger)
    .flatMap((condition) => {
      const variable = valueOf(condition, 'arg0');
      if (variable === '{{_event}}') return [];
      const type = canonicalTriggerType(condition.type);
      const negated = valueOf(condition, 'negate') === 'true' ? 'no ' : '';
      return [
        `${plain(variable.replace(/[{}]/g, ''))} ${negated}${OPERATORS[type] ?? safeName(condition.type ?? '', 20)} ${exact(valueOf(condition, 'arg1'))}`,
      ];
    })
    .join(' y ');
}

/** Solo qué trigger es, sin sus condiciones. */
function shortTrigger(id: string, byId: ReadonlyMap<string, Trigger>): string {
  const trigger = byId.get(id);
  if (!trigger) return describeTrigger(id, byId);
  return `${labelOf(trigger)} «${listenedEvent(trigger) || cleanName(trigger.name ?? '')}»`;
}

function describeTrigger(
  id: string,
  byId: ReadonlyMap<string, Trigger>,
  seen: ReadonlySet<string> = new Set()
): string {
  const trigger = byId.get(id);
  if (!trigger) return BUILT_IN_TRIGGERS[id] ?? 'un trigger que ya no está';
  const event = listenedEvent(trigger);
  if (event) {
    const conditions = describeConditions(trigger);
    return `${labelOf(trigger)} «${event}»${conditions ? `: ${conditions}` : ''}`;
  }
  const members = seen.has(id) ? [] : groupedTriggerIds(trigger);
  if (members.length > 0)
    return `${labelOf(trigger)} «${cleanName(trigger.name ?? '')}» (${members.map((member) => describeTrigger(member, byId, new Set([...seen, id]))).join(' + ')})`;
  const selector = valueOf(trigger, 'elementSelector') || valueOf(trigger, 'elementId');
  const conditions = [selector ? `elemento ${exact(selector)}` : '', describeConditions(trigger)]
    .filter(Boolean)
    .join(' y ');
  return `${labelOf(trigger)} «${cleanName(trigger.name ?? '')}»${conditions ? `: ${conditions}` : ''}`;
}

/** Lo que decide cuándo dispara, sin nombres ni ID: dos triggers iguales con otro nombre son la misma acción. */
function signatureOf(id: string, byId: ReadonlyMap<string, Trigger>, seen: ReadonlySet<string> = new Set()): string {
  const trigger = byId.get(id);
  if (!trigger) return id;
  const members = seen.has(id)
    ? []
    : groupedTriggerIds(trigger)
        .map((member) => signatureOf(member, byId, new Set([...seen, id])))
        .sort();
  const own = (trigger.parameter ?? []).filter((parameter) => !/trigger_?reference/i.test(JSON.stringify(parameter)));
  return JSON.stringify([canonicalTriggerType(trigger.type), conditionsOf(trigger), own, members]);
}

function consentLabel(tag: Tag): string {
  const status = tag.consentSettings?.consentStatus?.replace(/_/g, '').toLowerCase();
  if (status === 'notneeded') return 'no requiere adicional';
  if (status !== 'needed') return 'sin configurar';
  return `requiere ${(tag.consentSettings?.consentType?.list ?? []).flatMap((item) => cleanName(item.value ?? '', 40) || []).join(', ') || 'sin detalle'}`;
}

/** Tags que preparan la medición y no envían ninguna acción. */
const BASE_TYPES = new Set(['googtag', 'gaawc', 'gclidw']);
/** La moneda aparece con las dos claves según de dónde venga el tag. */
const ADS_DATA = ['conversionValue', 'currencyCode', 'currency', 'orderId'];

interface Send {
  platform: string;
  event: string;
  data: string[];
  conversion: MapRow['conversion'];
  method: string;
}

/** Lo que envía un tag, o nada si es una base o un script que no envía. */
function sendsOf(tag: Tag, version: Version, script: ScriptProfile | undefined): Send[] {
  if (BASE_TYPES.has(tag.type ?? '') || isSdkInstallTag(tag)) return [];
  const sdkName = extractSdkEventName(tag);
  if (sdkName)
    return [
      {
        platform: 'SDK de Tracking',
        event: cleanName(sdkName),
        data: parameterNamesOf(tag),
        conversion: 'sin dato',
        method: 'SDK de Tracking',
      },
    ];
  if (tag.type === 'html') {
    return (script?.calls ?? []).map(
      (call) =>
        ({
          ...call,
          conversion: call.platform === 'Google Ads' ? 'sí' : 'sin dato',
          method: 'HTML personalizado',
        }) as Send
    );
  }
  const method = tag.type?.startsWith('cvt_') ? 'plantilla' : 'tag nativo';
  const platform = platformLabel(tag, version.customTemplate ?? [], false);
  if (tag.type === 'awct') {
    const data = ADS_DATA.filter((key) => valueOf(tag, key));
    return [{ platform: 'Google Ads', event: 'sin dato', data, conversion: 'sí', method }];
  }
  if (tag.type === 'sp')
    return [{ platform: 'Google Ads', event: 'remarketing', data: parameterNamesOf(tag), conversion: 'no', method }];
  if (tag.type === 'flc' || tag.type === 'fls') {
    const activity = [
      valueOf(tag, 'groupTag') || valueOf(tag, 'groupTagString'),
      valueOf(tag, 'activityTag') || valueOf(tag, 'activityTagString'),
    ]
      .map(plain)
      .filter(Boolean)
      .join('/');
    return [
      {
        platform: 'Floodlight (Campaign Manager 360)',
        event: activity || 'sin dato',
        data: parameterNamesOf(tag),
        conversion: 'sí',
        method,
      },
    ];
  }
  const raw = valueOf(tag, 'eventName');
  const event = extractTagEventName(tag);
  return [
    {
      platform,
      // Un nombre que sale de una variable se dice de dónde sale: el valor no está en el contenedor.
      event: event ? cleanName(event) || '(nombre oculto)' : raw.includes('{{') ? `de ${plain(raw)}` : 'sin dato',
      data: parameterNamesOf(tag),
      conversion: 'sin dato',
      method,
    },
  ];
}

function detectionOf(
  tag: Tag,
  script: ScriptProfile | undefined,
  byId: ReadonlyMap<string, Trigger>,
  definers: ReadonlyMap<string, Set<string>>
): string {
  if (
    script?.optimizes.includes('delegación de eventos en el documento') ||
    (tag.type === 'html' && /addEventListener\(/.test(valueOf(tag, 'html')))
  )
    return 'script propio que escucha';
  const origin = (id: string): string[] => {
    const trigger = byId.get(id);
    if (!trigger) return ['carga de página'];
    const members = groupedTriggerIds(trigger);
    if (members.length > 0) return members.flatMap((member) => (member === id ? [] : origin(member)));
    const type = canonicalTriggerType(trigger.type);
    if (type === 'customevent') {
      const event = listenedEvent(trigger);
      if (event && /^(custom|ecommerce)\.track$/.test(event)) return ['SDK de Tracking'];
      const from = event ? [...(definers.get(event) ?? [])] : [];
      return [from.length > 0 ? `capa de datos que arma un tag de ${from.join(', ')}` : 'capa de datos del sitio'];
    }
    if (PAGE_TYPES.has(type)) return ['carga de página'];
    return [TRIGGER_LABELS[type] ? 'trigger nativo de GTM' : labelOf(trigger)];
  };
  return [...new Set((tag.firingTriggerId ?? []).flatMap(origin))].join(' y ') || 'sin trigger';
}

/** La configuración del SDK sin su `id` ni el orden de las claves, o null si no se leyó entera. */
function comparable(config: SdkConfig | null | undefined): string | null {
  if (!config) return null;
  let complete = true;
  const sorted = (value: unknown): unknown => {
    if (value === UNREADABLE) complete = false;
    if (Array.isArray(value)) return value.map(sorted);
    if (typeof value !== 'object' || value === null) return value;
    return Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => [key, sorted(item)]);
  };
  const rest = sorted(Object.fromEntries(Object.entries(config).filter(([key]) => key !== 'id')));
  return complete ? JSON.stringify(rest) : null;
}

/** Identidad de un envío: mismo destino, nombre, valores y condiciones. Con cualquier diferencia no es duplicado. */
function identityOf(tag: Tag, send: Send, byId: ReadonlyMap<string, Trigger>): string {
  // Dos copias de un evento del SDK solo cambian en el `id`: se compara lo que declaran.
  const config =
    comparable(readSdkEvent(tag)?.config) ?? (tag.parameter ?? []).map((parameter) => JSON.stringify(parameter)).sort();
  const firing = (tag.firingTriggerId ?? []).map((id) => signatureOf(id, byId)).sort();
  const blocking = (tag.blockingTriggerId ?? []).map((id) => signatureOf(id, byId)).sort();
  return JSON.stringify([tag.type, send.platform, send.event, config, firing, blocking]);
}

function piecesOf(version: Version): Array<[string, string]> {
  const triggers = version.trigger ?? [];
  const variables = version.variable ?? [];
  const tags = version.tag ?? [];
  const named = (list: readonly string[], max = 10) =>
    list.length === 0
      ? 'ninguno'
      : `${list.slice(0, max).join(', ')}${list.length > max ? ` y ${list.length - max} más` : ''}`;
  const counted = (list: readonly string[]) => (list.length === 0 ? 'ninguno' : `${list.length}: ${named(list)}`);
  const triggerName = (trigger: Trigger) => cleanName(trigger.name ?? '') || '(nombre oculto)';
  const firing = new Map<string, number>();
  for (const tag of tags) for (const id of tag.firingTriggerId ?? []) firing.set(id, (firing.get(id) ?? 0) + 1);
  const blocking = new Set(tags.flatMap((tag) => tag.blockingTriggerId ?? []));
  const grouped = new Set(triggers.flatMap((trigger) => groupedTriggerIds(trigger)));

  const uses = new Map(
    variables.map((variable) => [variable.name ?? '', references(variable).filter((name) => name !== variable.name)])
  );
  const used = new Set(references([tags, triggers, variables]));
  const known = new Map<string, string[]>();
  /** La cadena más larga que empieza en una variable. Cada una se calcula una vez, y un ciclo se corta donde se repite. */
  const chain = (name: string): string[] => {
    const saved = known.get(name);
    if (saved) return saved;
    known.set(name, []);
    const next = (uses.get(name) ?? []).filter((item) => uses.has(item)).map(chain);
    const longest = [name, ...(next.sort((a, b) => b.length - a.length)[0] ?? [])];
    known.set(name, longest);
    return longest;
  };
  const chains = variables
    .map((variable) => chain(variable.name ?? ''))
    .filter((item) => item.length >= 3)
    .sort((a, b) => b.length - a.length);
  // Las que ya forman parte de una cadena más larga no se repiten.
  const heads = chains.filter(
    (item) => !chains.some((other) => other !== item && other.length > item.length && other.includes(item[0]!))
  );

  const byType = tally(triggers.map(labelOf))
    .map((item) => `${item.name} (${item.count})`)
    .join(', ');
  return [
    ['Triggers', triggers.length === 0 ? 'ninguno' : `${triggers.length}: ${byType}`],
    ['Con condiciones', String(triggers.filter((trigger) => describeConditions(trigger)).length)],
    ['Excepciones', named(triggers.filter((trigger) => blocking.has(trigger.triggerId ?? '')).map(triggerName))],
    [
      'Grupos',
      named(
        triggers
          .filter((trigger) => groupedTriggerIds(trigger).length > 0)
          .map((trigger) => `${triggerName(trigger)} (${groupedTriggerIds(trigger).length})`)
      ),
    ],
    [
      'Compartidos',
      named(
        triggers
          .filter((trigger) => (firing.get(trigger.triggerId ?? '') ?? 0) > 1)
          .map((trigger) => `${triggerName(trigger)} (${firing.get(trigger.triggerId!)} tags)`)
      ),
    ],
    [
      'Triggers sin uso',
      counted(
        triggers
          .filter(
            (trigger) =>
              ![
                firing.has(trigger.triggerId ?? ''),
                blocking.has(trigger.triggerId ?? ''),
                grouped.has(trigger.triggerId ?? ''),
              ].includes(true)
          )
          .map(triggerName)
      ),
    ],
    ['Variables', variables.length === 0 ? 'ninguna' : String(variables.length)],
    [
      'Cadenas de variables',
      heads.length === 0
        ? 'ninguna'
        : heads
            .slice(0, 5)
            .map((item) => item.map((name) => cleanName(name) || '(oculto)').join(' → '))
            .join('; '),
    ],
    [
      'Variables sin uso',
      counted(
        variables
          .filter((variable) => !used.has(variable.name ?? ''))
          .map((variable) => cleanName(variable.name ?? '') || '(nombre oculto)')
      ),
    ],
  ];
}

export function buildMap(inputs: readonly MapInput[]): ClientMap {
  const definers = new Map<string, Set<string>>();
  const senders = new Map<string, Set<string>>();
  const add = (map: Map<string, Set<string>>, event: string, alias: string) =>
    map.set(event, (map.get(event) ?? new Set()).add(alias));
  for (const { propertyAlias, version, scripts } of inputs) {
    for (const script of scripts) for (const event of script.pushes) add(definers, event, propertyAlias);
    for (const tag of version.tag ?? []) {
      const sdk = tag.paused === true ? null : readSdkEvent(tag);
      if (!sdk) continue;
      add(definers, cleanName(sdk.name), propertyAlias);
      // Un recorrido que vence envía otro evento, que también sale de este tag.
      const otherwise = (sdk.config?.otherwise as SdkConfig | undefined)?.name;
      if (typeof otherwise === 'string') add(definers, cleanName(otherwise), propertyAlias);
    }
  }

  const rows: MapRow[] = [];
  const seen = new Map<
    string,
    Array<{ alias: string; hosts: readonly string[]; tag: string; event: string; platform: string }>
  >();
  const pieces: ClientMap['pieces'] = {};
  for (const { propertyAlias, version, scripts, hosts } of inputs) {
    const byId = new Map((version.trigger ?? []).map((trigger) => [trigger.triggerId ?? '', trigger]));
    const scriptById = new Map(
      scripts.filter((script) => script.kind === 'HTML personalizado').map((script) => [script.id, script])
    );
    pieces[propertyAlias] = piecesOf(version);
    for (const tag of version.tag ?? []) {
      if (tag.paused === true) continue;
      const script = scriptById.get(tag.tagId ?? '');
      const sends = sendsOf(tag, version, script);
      // Escuchar un evento de la capa de datos ya es enviarlo.
      for (const id of sends.length > 0 ? (tag.firingTriggerId ?? []) : []) {
        const listened = byId.get(id) && listenedEvent(byId.get(id)!);
        if (listened && !/^(custom|ecommerce)\.track$/.test(listened)) add(senders, listened, propertyAlias);
      }
      if (sends.length === 0) continue;
      const exceptions = (tag.blockingTriggerId ?? []).map((id) => shortTrigger(id, byId));
      const fired = (tag.firingTriggerId ?? []).map((id) => describeTrigger(id, byId)).join(' o ') || 'sin trigger';
      const sdk = readSdkEvent(tag);
      const declared = sdk ? describeSdkAction(sdk.config) : null;
      // El trigger de un evento del SDK solo importa si limita dónde se registra.
      const limited = (tag.firingTriggerId ?? []).some(
        (id) =>
          !BUILT_IN_TRIGGERS[id] &&
          !(
            byId.get(id) &&
            PAGE_TYPES.has(canonicalTriggerType(byId.get(id)!.type)) &&
            !describeConditions(byId.get(id)!)
          )
      );
      const base = declared ? `${declared.action}${limited ? `; configurado con ${fired}` : ''}` : fired;
      const action = `${base}${exceptions.length ? `; salvo ${exceptions.join(' o ')}` : ''}`;
      const detection = declared?.detection ?? detectionOf(tag, script, byId, definers);
      const name = cleanName(tag.name ?? '') || '(nombre oculto)';
      for (const send of sends) {
        rows.push({
          propertyAlias,
          tag: name,
          action,
          platform: send.platform,
          event: send.event,
          data: send.data.flatMap((item) => cleanName(item, 60) || []),
          conversion: send.conversion,
          consent: consentLabel(tag),
          detection: `${detection} · ${send.method}`,
        });
        if (send.event === 'sin dato') continue;
        const identity = identityOf(tag, send, byId);
        seen.set(identity, [
          ...(seen.get(identity) ?? []),
          { alias: propertyAlias, hosts, tag: name, event: send.event, platform: send.platform },
        ]);
      }
    }
  }

  const duplicates = [...seen.values()].flatMap((items): Duplicate[] => {
    const repeated = items.filter((item) =>
      items.some(
        (other) =>
          other !== item && (other.alias === item.alias || other.hosts.some((host) => item.hosts.includes(host)))
      )
    );
    return repeated.length > 1
      ? [
          {
            event: repeated[0]!.event,
            platform: repeated[0]!.platform,
            tags: repeated.map((item) => `${item.alias}: ${item.tag}`),
          },
        ]
      : [];
  });
  const relations = [...new Set([...definers.keys(), ...senders.keys()])]
    .filter(Boolean)
    .map((event) => ({ event, definedBy: [...(definers.get(event) ?? [])], sentBy: [...(senders.get(event) ?? [])] }));
  return { rows, pieces, relations, duplicates };
}
