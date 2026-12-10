/**
 * "Solo pasan los aprobados" (regla de producto, ver ARCHITECTURE.md sección
 * 11): al publicar una versión, los tags gestionados
 * por el agente cuyo QA NO está aprobado (o tienen rechazo humano) quedan
 * pausados en la versión — presentes pero inertes — mientras que los aprobados
 * quedan activos. No se bloquea la publicación: solo pasan los aprobados, y el
 * catálogo (src/catalog/reconcile.ts) omite los pausados.
 *
 * Este módulo decide quién va y quién se pausa, y aplica el pausado/des-pausado
 * de forma idempotente. Se llama desde POST /versions del Panel de aprobación
 * (src/approval/routes.ts) ANTES de crear la versión, para que la versión que
 * se aprueba ya contenga el estado correcto.
 *
 * Sin selección: un tag gestionado SIN ningún pending item (p. ej. adoptado de un
 * contenedor existente y nunca registrado para QA) se considera publicable — no se
 * pausa en silencio algo que ya venía corriendo sin ciclo de QA.
 *
 * Con selección ("Publicar seleccionados") la regla es estricta y se aplica en el
 * servidor: solo pasa activo lo marcado (y aprobado) y lo que ya está publicado sin
 * cambios. Todo tag que cambió y no se marcó queda pausado, tenga o no pending item.
 * Los triggers, variables y eliminaciones no se pueden pausar y viajan siempre en
 * la versión (GTM versiona el workspace completo): sin un tag activo que los use
 * no hacen nada. Un tag cambiado que GTM Tracking Agent no gestiona no se puede pausar ni marcar:
 * la publicación parcial se rechaza (falla cerrado).
 */
import { resolveAgentCredential } from '../gtm/credentials.js';
import { getGtmClientForCredential, getProperty } from '../gtm/client.js';
import { getPauseReasons, listAgentManagedEntities, stripAgentPrefix } from '../gtm/attribution.js';
import { listMostRecentPendingItemsForEntities, type PendingItemRecord } from '../gtm/pending-items.js';
import { gtm_pause_tag, gtm_unpause_tag } from '../mcp/tools/gtm.tools.js';
import { AppError } from '../lib/errors.js';
import { sameConfiguration } from './entity-compare.js';
import { childLogger } from '../lib/logger.js';

const log = childLogger('approval.publish-split');

/** Motivo con el que el agente pausa un tag no aprobado — mismo texto que llega al popup del panel. */
export const AUTO_PAUSE_REASON = 'El tag no pasó la validación y quedó en pausa hasta que se apruebe.';

export interface PublishSplitEntry {
  tagId: string;
  entityName: string;
}

export interface PublishSplit {
  toPublish: PublishSplitEntry[];
  toPause: PublishSplitEntry[];
  /** Tags gestionados que ya están pausados en el workspace (pausa humana o de un ciclo anterior). */
  pausedTagIds: string[];
  /** Con selección: tags activos y cambiados que GTM Tracking Agent no gestiona; no se pueden dejar fuera, bloquean la publicación parcial. */
  unselectable: PublishSplitEntry[];
}

export function isApprovedForPublish(item: PendingItemRecord | null): boolean {
  return item !== null && item.qaStatus === 'approved' && item.rejectedAt === null;
}

/**
 * Decide, para cada tag gestionado del workspace, si va a publicarse activo o
 * si se pausa por QA no aprobado. No muta nada — solo lee.
 *
 * `selectedTagIds` (selección por checkbox del Panel de aprobación): acota
 * qué pasa activo. Sin selección (`undefined`) aplica a todo, comportamiento
 * de siempre; con selección, un tag gestionado que NO esté seleccionado (o que
 * no tenga pending item, y por eso no tenga checkbox) se pausa igual que uno no
 * aprobado, salvo que ya esté publicado y activo con la misma configuración
 * (no cambió, así que pausarlo apagaría algo que la persona no tocó). El gate
 * de QA sigue mandando siempre: seleccionado pero no aprobado → se pausa.
 * Con selección, la versión publicada debe poder leerse: si falla, falla todo.
 */
export async function computePublishSplit(
  propertyAlias: string,
  workspaceId: string,
  opts?: { selectedTagIds?: ReadonlySet<string> }
): Promise<PublishSplit> {
  const credential = await resolveAgentCredential(propertyAlias);
  const client = getGtmClientForCredential(credential);
  const property = await getProperty(propertyAlias);

  // Un set vacío es "sin selección": sin checkbox marcado se publica el workspace completo.
  const selection = opts?.selectedTagIds?.size ? opts.selectedTagIds : null;
  // Las tres lecturas son independientes: van a la vez (la versión publicada solo
  // hace falta cuando hay selección que acotar). Si con selección no se puede leer
  // la versión publicada, falla: sin saber qué está en vivo no se puede decidir qué
  // pausar, y pausar de más apagaría lo que ya funciona (falla cerrado, no se crea versión).
  const [managedTags, workspaceTags, live] = await Promise.all([
    listAgentManagedEntities(propertyAlias, 'tag'),
    client.listTags(property, workspaceId),
    selection
      ? client.getLiveVersion(property).catch((error: unknown) => {
          // Un contenedor que nunca publicó no tiene versión en vivo: todo es nuevo.
          if (error instanceof AppError && error.code === 'GTM_NOT_FOUND') return null;
          throw error;
        })
      : Promise.resolve(null),
  ]);
  const managedIds = new Set(managedTags.map((t) => t.gtmEntityId));
  const tagById = new Map(workspaceTags.map((tag) => [tag.tagId!, tag]));
  const pendingByEntity = await listMostRecentPendingItemsForEntities(propertyAlias, [...managedIds]);

  const liveById = new Map((live?.tag ?? []).map((tag) => [tag.tagId!, tag]));
  const isAlreadyLive = (tagId: string): boolean => {
    const published = liveById.get(tagId);
    // El estado de pausa del workspace no cuenta: una pausa automática de un intento anterior se deshace.
    return published !== undefined && published.paused !== true && sameConfiguration(published, tagById.get(tagId), ['paused']);
  };

  const toPublish: PublishSplitEntry[] = [];
  const toPause: PublishSplitEntry[] = [];
  const pausedTagIds: string[] = [];

  for (const tagId of managedIds) {
    const tag = tagById.get(tagId);
    if (!tag) continue; // no está en el workspace, no se decide acá

    const entityName = stripAgentPrefix(tag.name ?? tagId);
    if (tag.paused === true) pausedTagIds.push(tagId);

    // Un tag ya pausado sigue entrando al split: si está aprobado puede volver
    // a la vida (syncPauseState lo des-pausa solo si la razón es automática,
    // nunca una humana); si no, queda pausado sin pisar la razón previa.
    // Sin selección, un tag sin pending item (legado/adoptado) se publica: nunca
    // se pausa en silencio algo que ya corría sin ciclo de QA (ver cabecera).
    const pendingItem = pendingByEntity.get(tagId) ?? null;
    // Con selección solo pasa lo marcado y lo que ya está publicado sin cambios;
    // todo lo demás que cambió se pausa, tenga o no pending item (no tiene
    // checkbox, así que no puede estar marcado).
    const withinSelection = !selection || (pendingItem !== null && selection.has(tagId)) || isAlreadyLive(tagId);
    if (!withinSelection) {
      toPause.push({ tagId, entityName });
    } else if (pendingItem === null || isApprovedForPublish(pendingItem)) {
      toPublish.push({ tagId, entityName });
    } else {
      toPause.push({ tagId, entityName });
    }
  }

  // Tags que GTM Tracking Agent no gestiona (creados a mano en GTM). Con selección no pueden
  // marcarse ni pausarse (no hay dónde guardar el motivo de la pausa sin tomarlos
  // como propios), así que si cambiaron y están activos la publicación se bloquea.
  const unselectable: PublishSplitEntry[] = [];
  if (selection) {
    for (const tag of workspaceTags) {
      const tagId = tag.tagId;
      if (!tagId || managedIds.has(tagId) || tag.paused === true || isAlreadyLive(tagId)) continue;
      unselectable.push({ tagId, entityName: stripAgentPrefix(tag.name ?? tagId) });
    }
  }

  return { toPublish, toPause, pausedTagIds, unselectable };
}

/**
 * Aplica el pausado/des-pausado idempotente sobre el workspace, para que la
 * próxima versión que se cree (y publique) contenga: aprobados activos, no
 * aprobados pausados.
 *
 * - No aprobado y aún activo → se pausa con AUTO_PAUSE_REASON.
 * - No aprobado y ya pausado → se deja (no se pisa una razón humana previa).
 * - Aprobado y pausado con la razón automática → se des-pausa.
 * - Aprobado y pausado por un humano → se deja pausado (decisión humana).
 */
export async function syncPauseState(
  propertyAlias: string,
  workspaceId: string,
  opts?: { selectedTagIds?: ReadonlySet<string> }
): Promise<PublishSplit> {
  const split = await computePublishSplit(propertyAlias, workspaceId, opts);
  // Falla cerrado, antes de tocar nada: no se crea una versión con un cambio activo que nadie marcó.
  if (split.unselectable.length > 0) {
    const names = split.unselectable.slice(0, 5).map((entry) => `"${entry.entityName}"`).join(', ');
    const more = split.unselectable.length > 5 ? ` y ${split.unselectable.length - 5} más` : '';
    throw new AppError(
      'VALIDATION_ERROR',
      `No se creó ninguna versión: hay cambios en tags que GTM Tracking Agent no gestiona (${names}${more}) y no se pueden dejar fuera de una publicación parcial. Publica sin marcar nada o revisa esos tags en GTM.`
    );
  }
  if (split.toPause.length === 0 && split.toPublish.length === 0) return split;

  const pausedIds = new Set(split.pausedTagIds);
  const reasons = await getPauseReasons(propertyAlias, [
    ...split.toPause.map((e) => e.tagId),
    ...split.toPublish.map((e) => e.tagId),
  ]);

  // Pausas y des-pausas son independientes entre sí: van a la vez (el gateway acota
  // cuántas salen en paralelo). Si alguna falla, se espera a las demás y se propaga
  // el primer error, de modo que no se crea una versión con el pausado a medias.
  const changes: Array<Promise<void>> = [];
  for (const entry of split.toPause) {
    if (pausedIds.has(entry.tagId)) continue; // ya pausado: no pisar la razón
    changes.push(gtm_pause_tag(propertyAlias, workspaceId, entry.tagId, AUTO_PAUSE_REASON));
  }
  for (const entry of split.toPublish) {
    if (!pausedIds.has(entry.tagId)) continue;
    if (reasons[entry.tagId] === AUTO_PAUSE_REASON) changes.push(gtm_unpause_tag(propertyAlias, workspaceId, entry.tagId));
  }
  const settled = await Promise.allSettled(changes);
  const failed = settled.find((result): result is PromiseRejectedResult => result.status === 'rejected');
  if (failed) throw failed.reason;

  if (split.toPause.length > 0) {
    log.info(
      { propertyAlias, workspaceId, paused: split.toPause.map((e) => e.entityName) },
      'tags no aprobados pausados automáticamente antes de versionar'
    );
  }
  return split;
}
