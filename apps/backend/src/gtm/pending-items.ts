/**
 * CRUD de `pending_items` (ver DATABASE.md) — items acumulados en el
 * workspace activo, con su estado de QA. El límite de reintentos (Fase 4,
 * ver src/qa/failure-classifier.ts) se cuenta por fila de esta tabla, no
 * por workspace (ver DATABASE.md, nota final).
 */
import { randomUUID } from 'node:crypto';
import { and, desc, eq, inArray, isNull, ne } from 'drizzle-orm';
import { db } from '../db/client.js';
import { gtmProperties, pendingItems } from '../db/schema.js';
import { AppError } from '../lib/errors.js';
import type { DiscoveryScreenshot, EntityRef, QASpec } from './types.js';

export type PendingItemQaStatus = 'pending' | 'approved' | 'in_review' | 'paused' | 'manual_required';

export interface PendingItemRecord {
  id: string;
  /** Nullable solo en filas creadas antes de esta columna — todo pending_item nuevo la trae siempre (ver DATABASE.md). */
  propertyAlias: string | null;
  workspaceId: string;
  entityType: EntityRef['entityType'];
  entityId: string;
  entityName: string;
  requestedAt: Date;
  qaStatus: PendingItemQaStatus;
  qaSpec: QASpec | null;
  lastQaResult: unknown;
  /** La IA lo completa en el mismo turno en el que registra el item (ve el tag recién configurado) — ver src/catalog/reconcile.ts para cómo se fusiona en el catálogo real recién al publicar. */
  parameterDescriptions: Record<string, string> | null;
  /** Marca "Rechazado" del Detalle de Validación — la setea POST /reject sobre los items del workspace y la limpia run-qa. Independiente de qaStatus. */
  rejectedAt: Date | null;
  rejectedNote: string | null;
  /** Cuándo pasó QA la última vez ("Fecha de revisión" en Aprobación) — null si nunca se aprobó. */
  reviewedAt: Date | null;
  /** Auditoría de la última corrida de Preview 1 manual (ARCHITECTURE.md 7.8/7.9) — separado de `lastQaResult`, que sigue siendo el resultado de la automatización. */
  manualPreviewResult: unknown;
  manualPreviewAt: Date | null;
  manualPreviewBy: string | null;
  /** Aprobación manual (approver+) — la única vía para sacar un item de `manual_required` cuando el bloqueo de Playwright es persistente. Ver `approveManually`. */
  manualApprovalNote: string | null;
  manualApprovedBy: string | null;
  manualApprovedAt: Date | null;
  /** Foto tomada al descubrir el elemento (nunca en QA) — ver gtm/discovery-screenshot.ts. Null si el modelo no reenvió el id de descubrimiento o ya había vencido. */
  discoveryScreenshot: DiscoveryScreenshot | null;
}

export async function registerPendingItem(
  propertyAlias: string,
  workspaceId: string,
  entity: EntityRef,
  qaSpec: QASpec,
  parameterDescriptions?: Record<string, string>,
  discoveryScreenshot?: DiscoveryScreenshot | null
): Promise<{ id: string }> {
  const id = randomUUID();
  await db.insert(pendingItems).values({
    id,
    propertyAlias,
    workspaceId,
    entityType: entity.entityType,
    entityId: entity.entityId,
    entityName: entity.entityName,
    requestedAt: new Date(),
    qaStatus: 'pending',
    qaSpec,
    lastQaResult: null,
    parameterDescriptions: parameterDescriptions ?? null,
    discoveryScreenshot: discoveryScreenshot ?? null,
  });
  return { id };
}

export async function getPendingItem(id: string): Promise<PendingItemRecord> {
  const [row] = await db.select().from(pendingItems).where(eq(pendingItems.id, id));
  if (!row) {
    throw new AppError('VALIDATION_ERROR', `pending_item desconocido: "${id}"`);
  }
  return row as PendingItemRecord;
}

export async function updatePendingItemQaResult(
  id: string,
  qaStatus: PendingItemQaStatus,
  lastQaResult: unknown
): Promise<void> {
  // Compare-and-set: `approved` es terminal y es lo que consume el gate de
  // publicación (`approval/publish-split.ts`), así que un resultado viejo o de una
  // corrida concurrente NO puede pisarlo (auditoría 2026-09-19). El resto de los
  // estados sí se actualizan normalmente.
  await db
    .update(pendingItems)
    .set({ qaStatus, lastQaResult, ...(qaStatus === 'approved' ? { reviewedAt: new Date() } : {}) })
    .where(and(eq(pendingItems.id, id), ne(pendingItems.qaStatus, 'approved')));
}

/**
 * Deja constancia de la última corrida de Preview 1 manual (botón "Generar
 * preview manual", ARCHITECTURE.md 7.8/7.9) — puramente informativo, NUNCA
 * cambia `qaStatus` por sí solo (eso requiere una decisión humana explícita,
 * ver `approveManually`). Sin esto, dos personas revisando el mismo item en
 * momentos distintos no tenían forma de saber que ya se había intentado.
 */
export async function recordManualPreviewResult(id: string, result: unknown, ranBy: string): Promise<void> {
  await db
    .update(pendingItems)
    .set({ manualPreviewResult: result, manualPreviewAt: new Date(), manualPreviewBy: ranBy })
    .where(eq(pendingItems.id, id));
}

/**
 * Escape valve para `manual_required` (ARCHITECTURE.md 7.9): sin esto, un
 * item cuyo bloqueo de Playwright es persistente (ej. un CAPTCHA permanente
 * en ese sitio) queda pausado para siempre al publicar — `syncPauseState`
 * (src/approval/publish-split.ts) solo deja pasar `qaStatus === 'approved'`,
 * y nada más que el ciclo automático de Playwright escribía ese valor.
 *
 * A propósito exige que el item esté EXACTAMENTE en `manual_required` — la
 * condición va DENTRO del `WHERE` (no un chequeo previo en memoria, mismo
 * patrón que `verifyAndConsumeApprovalRecord`, `approval/store.ts:119-131`),
 * para que sea atómico: dos requests concurrentes sobre el mismo item (doble
 * click, o dos approvers a la vez) nunca pueden pisarse la auditoría — el
 * segundo `UPDATE` no matchea ninguna fila (ya no está en `manual_required`)
 * y `approveManually` lo señala devolviendo `false`, en vez de sobreescribir
 * en silencio quién/por qué quedó registrado. No es un atajo genérico para
 * saltear QA sobre cualquier estado, solo la salida de ese estado puntual.
 * Reusa `reviewedAt` (misma columna que usa la aprobación automática —
 * "Fecha de revisión" en Aprobación no distingue el origen) y dos columnas
 * propias (`manualApprovalNote`/`manualApprovedBy`) para que quede quién y
 * por qué, igual que `rejectedNote`/`rejectedBy` en el rechazo.
 *
 * @returns `true` si el item estaba en `manual_required` y quedó aprobado;
 * `false` si no (ya no estaba en ese estado — otra aprobación concurrente ya
 * lo movió, o directamente nunca estuvo ahí).
 */
export async function approveManually(id: string, note: string, approvedBy: string): Promise<boolean> {
  const now = new Date();
  const [updated] = await db
    .update(pendingItems)
    .set({
      qaStatus: 'approved',
      reviewedAt: now,
      manualApprovalNote: note,
      manualApprovedBy: approvedBy,
      manualApprovedAt: now,
    })
    .where(and(eq(pendingItems.id, id), eq(pendingItems.qaStatus, 'manual_required')))
    .returning();
  return updated !== undefined;
}

/**
 * Para el Panel de pendientes (③ en REQUIREMENTS.md): lista de todo lo
 * acumulado en el workspace activo, con su estado individual.
 */
/**
 * Selección explícita de columnas, SIN `discoveryScreenshot` a propósito:
 * este listado se re-consulta seguido (polling del Panel de Pendientes) y
 * un base64 de varios KB por fila multiplicado por N items infla ese
 * tráfico sin necesidad — la foto solo se muestra en el detalle de un item
 * puntual (GET .../pending-items/:id/qa-result), que sí la incluye.
 */
/**
 * Firma del último lote de QA ya avisado por email ("listo para aprobar").
 *
 * El workspace rota en cada versión, así que el cursor se guarda en la propiedad:
 * si el conjunto de items resueltos no cambió, no hay que volver a avisar
 * (auditoría 2026-09-19: cada re-corrida reenviaba el email y listaba aprobados
 * históricos).
 */
export async function getQaNotifiedSignature(propertyAlias: string): Promise<string | null> {
  const [fila] = await db
    .select({ firma: gtmProperties.qaNotifiedSignature })
    .from(gtmProperties)
    .where(eq(gtmProperties.alias, propertyAlias));
  return fila?.firma ?? null;
}

export async function setQaNotifiedSignature(propertyAlias: string, firma: string): Promise<void> {
  await db.update(gtmProperties).set({ qaNotifiedSignature: firma }).where(eq(gtmProperties.alias, propertyAlias));
}

export function listPendingItemsForWorkspace(workspaceId: string): Promise<PendingItemRecord[]>;
export function listPendingItemsForWorkspace(propertyAlias: string, workspaceId: string): Promise<PendingItemRecord[]>;
export async function listPendingItemsForWorkspace(
  first: string,
  second?: string
): Promise<PendingItemRecord[]> {
  const propertyAlias = second === undefined ? undefined : first;
  const workspaceId = second ?? first;
  const workspacePredicate =
    propertyAlias === undefined
      ? eq(pendingItems.workspaceId, workspaceId)
      : and(eq(pendingItems.propertyAlias, propertyAlias), eq(pendingItems.workspaceId, workspaceId));
  const rows = await db
    .select({
      id: pendingItems.id,
      propertyAlias: pendingItems.propertyAlias,
      workspaceId: pendingItems.workspaceId,
      entityType: pendingItems.entityType,
      entityId: pendingItems.entityId,
      entityName: pendingItems.entityName,
      requestedAt: pendingItems.requestedAt,
      qaStatus: pendingItems.qaStatus,
      qaSpec: pendingItems.qaSpec,
      lastQaResult: pendingItems.lastQaResult,
      parameterDescriptions: pendingItems.parameterDescriptions,
      rejectedAt: pendingItems.rejectedAt,
      rejectedNote: pendingItems.rejectedNote,
      reviewedAt: pendingItems.reviewedAt,
      manualPreviewResult: pendingItems.manualPreviewResult,
      manualPreviewAt: pendingItems.manualPreviewAt,
      manualPreviewBy: pendingItems.manualPreviewBy,
      manualApprovalNote: pendingItems.manualApprovalNote,
      manualApprovedBy: pendingItems.manualApprovedBy,
      manualApprovedAt: pendingItems.manualApprovedAt,
    })
    .from(pendingItems)
    .where(workspacePredicate)
    .orderBy(desc(pendingItems.requestedAt));

  // La cola visible y el gate de publicación deben resolver una re-registración
  // de la misma entidad de la misma forma: el intento más reciente gana. Sin
  // este dedupe la UI podía mostrar un item viejo mientras el split usaba otro.
  const latestByEntity = new Map<string, PendingItemRecord>();
  for (const row of rows) {
    // Los ids de GTM son únicos por tipo de entidad, no necesariamente entre
    // tags, triggers y variables; no mezclar dos recursos distintos que
    // casualmente compartan el mismo string de id.
    const entityKey = `${row.entityType}:${row.entityId}`;
    if (!latestByEntity.has(entityKey)) {
      latestByEntity.set(entityKey, { ...row, discoveryScreenshot: null } as PendingItemRecord);
    }
  }
  return [...latestByEntity.values()];
}

/**
 * Para enlazar la evidencia del QA en el Catálogo de eventos (REQUIREMENTS.md
 * "④"/"⑤" piden un link a la evidencia) — el `entityId` (el id real de GTM)
 * es estable más allá de en qué workspace se pidió, pero **solo es único
 * dentro de un contenedor**: el `propertyAlias` es obligatorio porque dos
 * propiedades pueden tener un tag con el mismo id (bug real de auditoría
 * 2026-09-18: sin el alias, este lookup podía devolver el item de OTRA
 * propiedad y con eso el gate "solo pasan los aprobados" se evaluaba contra
 * el item equivocado). Puede haber más de un `pending_item` para el mismo
 * entityId si se volvió a pedir en un workspace posterior — se toma el más
 * reciente.
 */
export async function getMostRecentPendingItemForEntity(
  propertyAlias: string,
  entityId: string
): Promise<PendingItemRecord | null> {
  const [row] = await db
    .select()
    .from(pendingItems)
    .where(and(eq(pendingItems.propertyAlias, propertyAlias), eq(pendingItems.entityId, entityId)))
    .orderBy(desc(pendingItems.requestedAt))
    .limit(1);
  return (row as PendingItemRecord) ?? null;
}

/**
 * Equivalente por lote de `getMostRecentPendingItemForEntity`. El panel de
 * aprobación consulta todos los tags gestionados de una vez; hacer un SELECT
 * por tag convertía el split de publicación en un N+1 innecesario.
 */
export async function listMostRecentPendingItemsForEntities(
  propertyAlias: string,
  entityIds: readonly string[]
): Promise<Map<string, PendingItemRecord>> {
  if (entityIds.length === 0) return new Map();

  const rows = await db
    .select()
    .from(pendingItems)
    // Solo tags: los ids de GTM son únicos por tipo, no entre tags, triggers y variables.
    .where(
      and(
        eq(pendingItems.propertyAlias, propertyAlias),
        eq(pendingItems.entityType, 'tag'),
        inArray(pendingItems.entityId, [...entityIds])
      )
    )
    .orderBy(desc(pendingItems.requestedAt));

  const latest = new Map<string, PendingItemRecord>();
  for (const row of rows) {
    if (!latest.has(row.entityId)) latest.set(row.entityId, row as PendingItemRecord);
  }
  return latest;
}

/**
 * Descarta los pending items de una entidad que se acaba de ELIMINAR en GTM.
 *
 * Un item apunta a una entidad concreta: si esa entidad ya no existe, el item
 * no se puede probar ni aprobar, y quedaba visible en el Panel de Pendientes
 * para siempre (gap real, 2026-09-18: `gtm_delete_tag` borraba el tag y su
 * atribución pero dejaba sus items en `in_review` apuntando a la nada — el
 * huérfano del tag 46 salió de ahí).
 *
 * Es un borrado explícito, atado a un borrado explícito de la entidad — nunca
 * limpieza en cascada automática (mismo criterio que `gtm_delete_trigger`/
 * `gtm_delete_variable`, que fallan cerrado si algo todavía las referencia).
 * Devuelve cuántos items se descartaron, para poder loguearlo.
 */
export async function discardPendingItemsForEntity(propertyAlias: string, entityId: string): Promise<number> {
  const discarded = await db
    .delete(pendingItems)
    .where(and(eq(pendingItems.propertyAlias, propertyAlias), eq(pendingItems.entityId, entityId)))
    .returning({ id: pendingItems.id });
  return discarded.length;
}

/**
 * Reapunta los pending items de una workspace a otra.
 *
 * Hace falta porque `create_version` de GTM **borra la workspace** y deja una
 * default nueva (verificado contra GTM el 2026-09-18: cada corrida de QA rotaba
 * 48 → 49). Los items guardan el `workspaceId` con el que se listan en el Panel
 * de Pendientes: si no se reapuntan, quedan apuntando a una workspace que ya no
 * existe y la propiedad muestra la lista vacía. Devuelve cuántos se movieron.
 */
export async function reassignPendingItemsWorkspace(
  propertyAlias: string,
  fromWorkspaceId: string,
  toWorkspaceId: string
): Promise<number> {
  const moved = await db
    .update(pendingItems)
    .set({ workspaceId: toWorkspaceId })
    .where(and(eq(pendingItems.propertyAlias, propertyAlias), eq(pendingItems.workspaceId, fromWorkspaceId)))
    .returning({ id: pendingItems.id });
  return moved.length;
}

/**
 * Para enlazar la evidencia del Catálogo de eventos (REQUIREMENTS.md "④"/"⑤"):
 * la regla de producto "solo pasan los aprobados" exige que la evidencia de una
 * fila activa sea el último QA **aprobado y sin rechazo humano** del evento —
 * un run posterior `in_review` (por una re-registración que nunca se publicó)
 * no debe manchar la evidencia de lo que SÍ está en vivo. Es lo que usa
 * src/catalog/reconcile.ts (upsertActiveRow). `rejectedAt` lo marca POST /reject
 * (ver src/approval/routes.ts) y también bloquea la publicación.
 */
export async function getMostRecentApprovedPendingItemForEntity(
  propertyAlias: string,
  entityId: string
): Promise<PendingItemRecord | null> {
  const [row] = await db
    .select()
    .from(pendingItems)
    .where(
      and(
        eq(pendingItems.propertyAlias, propertyAlias),
        eq(pendingItems.entityId, entityId),
        eq(pendingItems.qaStatus, 'approved'),
        isNull(pendingItems.rejectedAt)
      )
    )
    .orderBy(desc(pendingItems.requestedAt))
    .limit(1);
  return (row as PendingItemRecord) ?? null;
}
