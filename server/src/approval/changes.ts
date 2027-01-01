/** Qué cambia entre dos contenidos de un contenedor, con el antes y el después de cada campo. */
import type { tagmanager_v2 } from 'googleapis';
import { diffLines } from 'diff';
import { references } from '../catalog/config-fingerprint.js';
import { stripAgentPrefix } from '../gtm/attribution.js';
import { sameConfiguration } from './entity-compare.js';

type AnyEntity = Record<string, unknown> & { name?: string | null };
type Content = Pick<
  tagmanager_v2.Schema$ContainerVersion,
  'tag' | 'trigger' | 'variable' | 'customTemplate' | 'zone' | 'gtagConfig' | 'builtInVariable'
>;

export interface FieldChange {
  /** Campo de GTM. En los parámetros, `parameter.<clave>`. */
  field: string;
  before: string | null;
  after: string | null;
  /** Solo en textos de varias líneas, como el HTML personalizado: líneas quitadas (-) y agregadas (+). */
  lines?: string;
}

export interface EntityChange {
  type: keyof Content;
  id: string;
  name: string;
  change: 'added' | 'changed' | 'removed';
  managed: boolean;
  details: FieldChange[];
  /** Un trigger o una variable que cambió sin que cambie ningún tag que lo use. */
  travelsAlone?: boolean;
  /** Solo cambió de carpeta: no altera lo que se mide. */
  isFolderOnly?: boolean;
}

type Kind = EntityChange['type'];

const ID_KEYS: Record<Kind, string> = {
  tag: 'tagId',
  trigger: 'triggerId',
  variable: 'variableId',
  customTemplate: 'templateId',
  zone: 'zoneId',
  gtagConfig: 'gtagConfigId',
  builtInVariable: 'type',
};
/** Lo que se lee de un workspace. */
const BASE_KINDS: readonly Kind[] = ['tag', 'trigger', 'variable'];
/** Lo que trae una versión completa. */
export const ALL_KINDS = Object.keys(ID_KEYS) as Kind[];

/** Piezas del contenedor que no pasan por el QA de un evento. */
export const isContainerPiece = (change: EntityChange) => !BASE_KINDS.includes(change.type);

const IGNORED = new Set([
  'path',
  'accountId',
  'containerId',
  'workspaceId',
  'tagManagerUrl',
  'fingerprint',
  'tagId',
  'triggerId',
  'variableId',
  'templateId',
  'zoneId',
  'gtagConfigId',
  'parentFolderId',
]);
const MAX_VALUE = 300;
const MAX_LINES = 80;

const clip = (value: string, max: number) =>
  value.length > max ? `${value.slice(0, max)}… (${value.length} caracteres)` : value;

function asText(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/** Los parámetros van por clave: comparar la lista entera no dice qué cambió. */
function fieldsOf(entity: AnyEntity | undefined): Map<string, unknown> {
  const fields = new Map<string, unknown>();
  for (const [field, value] of Object.entries(entity ?? {})) {
    if (IGNORED.has(field)) continue;
    if (field === 'parameter' && Array.isArray(value)) {
      for (const item of value as tagmanager_v2.Schema$Parameter[])
        fields.set(`parameter.${item.key ?? ''}`, item.value ?? item.list ?? item.map);
    } else fields.set(field, value);
  }
  return fields;
}

function changedLines(before: string, after: string): string {
  const lines = diffLines(before, after).flatMap(({ value, added, removed }) =>
    added || removed
      ? value
          .replace(/\n$/, '')
          .split('\n')
          .map((line) => `${added ? '+' : '-'} ${clip(line, MAX_VALUE)}`)
      : []
  );
  return lines.length > MAX_LINES
    ? [...lines.slice(0, MAX_LINES), `… y ${lines.length - MAX_LINES} líneas más`].join('\n')
    : lines.join('\n');
}

function compareFields(before: AnyEntity | undefined, after: AnyEntity | undefined): FieldChange[] {
  const old = fieldsOf(before);
  const now = fieldsOf(after);
  return [...new Set([...old.keys(), ...now.keys()])].flatMap((field) => {
    if (sameConfiguration({ [field]: old.get(field) }, { [field]: now.get(field) })) return [];
    const previous = asText(old.get(field));
    const next = asText(now.get(field));
    const detail: FieldChange = {
      field,
      before: previous && clip(previous, MAX_VALUE),
      after: next && clip(next, MAX_VALUE),
    };
    const isMultiline = [previous, next].some(
      (text) => text !== null && (text.includes('\n') || text.length > MAX_VALUE)
    );
    return [isMultiline ? { ...detail, lines: changedLines(previous ?? '', next ?? '') } : detail];
  });
}

export function listChanges(
  before: Content | null,
  after: Content,
  managed: ReadonlySet<string> = new Set(),
  kinds: readonly Kind[] = BASE_KINDS
): EntityChange[] {
  const changes: EntityChange[] = [];
  for (const type of kinds) {
    const key = ID_KEYS[type];
    const index = (content: Content | null) =>
      new Map(((content?.[type] ?? []) as AnyEntity[]).map((entity) => [String(entity[key]), entity]));
    const old = index(before);
    const now = index(after);
    for (const id of new Set([...now.keys(), ...old.keys()])) {
      const previous = old.get(id);
      const current = now.get(id);
      if (previous && current && sameConfiguration(previous, current)) continue;
      const isFolderOnly = Boolean(previous && current && sameConfiguration(previous, current, ['parentFolderId']));
      changes.push({
        type,
        id,
        name: stripAgentPrefix(current?.name ?? previous?.name ?? id),
        change: !previous ? 'added' : !current ? 'removed' : 'changed',
        managed: managed.has(`${type}:${id}`),
        details: current ? compareFields(previous, current) : [],
        ...(isFolderOnly ? { isFolderOnly } : {}),
      });
    }
  }
  const changedTags = new Set(changes.filter((item) => item.type === 'tag').map((item) => item.id));
  const touchedTags = (after.tag ?? []).filter((tag) => changedTags.has(tag.tagId ?? ''));
  const usedVariables = new Set(references(touchedTags));
  const usedTriggers = new Set(
    touchedTags.flatMap((tag) => [...(tag.firingTriggerId ?? []), ...(tag.blockingTriggerId ?? [])])
  );
  for (const item of changes) {
    if ((item.type !== 'trigger' && item.type !== 'variable') || item.change === 'removed' || item.isFolderOnly)
      continue;
    const raw = ((after[item.type] ?? []) as AnyEntity[]).find(
      (entity) => String(entity[ID_KEYS[item.type]]) === item.id
    );
    const used = item.type === 'trigger' ? usedTriggers.has(item.id) : usedVariables.has(raw?.name ?? '');
    if (!used) item.travelsAlone = true;
  }
  return changes;
}
