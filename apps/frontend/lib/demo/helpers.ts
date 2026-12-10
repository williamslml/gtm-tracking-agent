/**
 * Utilidades compartidas por los manejadores de rutas del sandbox (diff del workspace, catálogo, versiones, rutas).
 */
import type { ContainerState, CustomHtmlDiff, DiffChange, GtmEntity, PropertyRole, WorkspaceDiff } from '../types';
import { emptyContainerState } from '../demo-seed';
import { state } from './store';

/** Mismo orden que apps/backend/src/access/property-access.ts (PROPERTY_ROLE_RANK) — usado para chequear rol server-side en mutaciones del sandbox que en producción exigen approver+ (ej. approve-manually). */
export const PROPERTY_ROLE_RANK: Record<PropertyRole, number> = { viewer: 0, editor: 1, approver: 2, admin: 3 };

/** Mismo plazo que src/rollback/publish-history-deletion.ts — la demo simula pedir/cancelar el borrado, no la purga real a los 30 días (no tiene sentido en un estado en memoria que se resetea al activar Sandbox). */
const PUBLISH_HISTORY_DELETION_GRACE_DAYS = 30;

/** Chequeo de formato mínimo, sin traer zod a este archivo (el resto del router ya valida a mano, ver POST /event-contracts) — mismo criterio que `z.string().email()` en src/notifications/routes.ts, pero sin la dependencia. */
export const EMAIL_FORMAT_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function daysUntilPublishHistoryDeletion(deletedAt: string): number {
  const elapsedDays = (Date.now() - new Date(deletedAt).getTime()) / (24 * 60 * 60 * 1000);
  return Math.max(0, Math.ceil(PUBLISH_HISTORY_DELETION_GRACE_DAYS - elapsedDays));
}

/** El contenido de un tag de Custom HTML viaja en su parámetro `html` (mismo criterio que src/approval/diff.ts). */
function extractHtmlContent(tag: GtmEntity): string | null {
  if ((tag.raw as { type?: string } | undefined)?.type !== 'html') return null;
  const parameter = (tag.raw as { parameter?: Array<{ key?: string; value?: string }> }).parameter;
  return parameter?.find((p) => p.key === 'html')?.value ?? null;
}

/** Reemplazo línea a línea del contenido HTML — la demo no depende del paquete `diff` (backend); produce `DiffChange` compatibles con el mismo render (DiffLine). */
function htmlLineChanges(oldContent: string, newContent: string): DiffChange[] {
  const split = (content: string): string[] =>
    content === '' ? [] : content.endsWith('\n') ? content.split('\n').slice(0, -1) : content.split('\n');
  const changes: DiffChange[] = [];
  for (const line of split(oldContent)) changes.push({ value: `${line}\n`, removed: true });
  for (const line of split(newContent)) changes.push({ value: `${line}\n`, added: true });
  return changes;
}

export function workspaceDiffFor(alias: string): WorkspaceDiff {
  const live = state.liveContainers[alias] ?? emptyContainerState();
  const workspace = state.workspaceContainers[alias] ?? emptyContainerState();
  const pauseReasons: Record<string, string> = {};
  const customHtmlDiffs: CustomHtmlDiff[] = [];
  const liveById = new Map(live.tags.map((tag) => [tag.entityId, tag]));

  for (const tag of workspace.tags) {
    if ((tag.raw as { paused?: boolean } | undefined)?.paused === true) {
      pauseReasons[tag.entityId] =
        `El tag "${tag.name}" llegó pausado en el workspace porque el agente lo pausó al detectar un fallo durante la validación. Queda pendiente de revisión antes de publicar.`;
    }
    const newHtml = extractHtmlContent(tag);
    if (newHtml === null) continue;
    const liveTag = liveById.get(tag.entityId);
    const oldHtml = liveTag ? (extractHtmlContent(liveTag) ?? '') : '';
    if (oldHtml === newHtml) continue;
    customHtmlDiffs.push({ tagId: tag.entityId, tagName: tag.name, changes: htmlLineChanges(oldHtml, newHtml) });
  }

  return { live, workspace, delta: {}, customHtmlDiffs, pauseReasons };
}

/** Espelo de src/approval/publish-split.ts (`syncPauseState`), simplificado a los tags con pending item del alias. `selectedItemIds` (selección por checkbox del Panel de Aprobación, ids de pending items): acota qué pasa activo — un tag con pending item NO seleccionado se pausa igual que uno sin QA aprobado; sin selección aplica a todo. */
export function syncPauseStateForDemo(alias: string, selectedItemIds?: string[]): void {
  const container = state.workspaceContainers[alias];
  if (!container) return;
  const items = ensureArray(state.pendingItems, alias);
  const itemByEntityId = new Map(items.filter((item) => item.entityType === 'tag').map((item) => [item.entityId, item]));
  const selectedIds = new Set(selectedItemIds ?? []);
  const scoped = selectedItemIds !== undefined && selectedItemIds.length > 0;
  for (const tag of container.tags) {
    if (tag.entityType !== 'tag') continue;
    const pendingItem = itemByEntityId.get(tag.entityId);
    if (!pendingItem) continue; // sin pending item no se decide (legado/adoptado: no se pausa en silencio)
    const approved = pendingItem.qaStatus === 'approved' && !pendingItem.rejectedAt;
    const withinSelection = scoped ? selectedIds.has(pendingItem.id) : true;
    const raw = tag.raw as { paused?: boolean };
    if (approved && withinSelection) {
      if (raw.paused === true) raw.paused = false;
    } else {
      raw.paused = true;
    }
  }
}

export function ensureArray<T>(map: Record<string, T[]>, key: string): T[] {
  if (!map[key]) map[key] = [];
  return map[key];
}

/** Espejo de la numeración de versiones de GTM: el siguiente número de versión del alias = máximo histórico (historial + filas del catálogo de esa propiedad) + 1. Nada de ids aleatorios — producción correlaciona versión con historial y catálogo, y el sandbox hace lo mismo. */
export function nextContainerVersionId(alias: string): string {
  let max = 0;
  for (const entry of state.publishHistory[alias] ?? []) {
    const n = Number(entry.containerVersionId);
    if (Number.isFinite(n) && n > max) max = n;
  }
  for (const row of state.catalogRows) {
    if (row.propertyAlias !== alias) continue;
    const n = Number(row.containerVersionId);
    if (Number.isFinite(n) && n > max) max = n;
  }
  return String(max + 1);
}

/**
 * Reconciliación del catálogo por CONTENIDO real de una versión de contenedor
 * (espejo de src/catalog/reconcile.ts) — la correlación es por nombre de tag,
 * no por versionId: las filas cuyo tag está activo (sin pausar) en el
 * contenedor quedan 'active' en `versionId` (si viene); las 'active' cuyo tag
 * ya no está (o quedó pausado, regla "solo pasan los aprobados") pasan a
 * 'rolled_back' — trazabilidad, nunca se borran.
 */
export function reconcileCatalogForTagsInContainer(alias: string, container: ContainerState, versionId?: string): void {
  const unpausedTagNames = new Set(
    container.tags
      .filter((tag) => tag.entityType === 'tag' && (tag.raw as { paused?: boolean })?.paused !== true)
      .map((tag) => tag.name)
  );
  for (const row of state.catalogRows) {
    if (row.propertyAlias !== alias) continue;
    if (unpausedTagNames.has(row.tagName)) {
      row.status = 'active';
      if (versionId) row.containerVersionId = versionId;
    } else if (row.status === 'active') {
      row.status = 'rolled_back';
    }
  }
}

/** Mueve la entrada de una colección keyed por alias (espejo de src/gtm/property-rename.ts, que repuntea el alias en todas las tablas). */
export function moveRecordKey<T>(map: Record<string, T>, from: string, to: string): void {
  if (!(from in map)) return;
  map[to] = map[from];
  delete map[from];
}

/** Segmentos no-vacíos de un pathname (sin query string). */
export function segments(pathname: string): string[] {
  return pathname.split('/').filter(Boolean);
}
