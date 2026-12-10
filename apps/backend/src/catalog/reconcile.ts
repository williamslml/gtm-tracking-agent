/**
 * Reconciliación de published_events_catalog tras una publicación real o un
 * rollback — ver ARCHITECTURE.md.
 * "Se llena automáticamente como efecto secundario de cada
 * gtm_publish_version() real — nunca se escribe a mano" (DATABASE.md).
 *
 * DATABASE.md no guarda un gtm_entity_id en esta tabla (solo tag_name) —
 * la correlación entre versiones se hace por nombre de tag, con el prefijo
 * `[Agent]` normalizado. Es una limitación real del schema documentado, no
 * una elección arbitraria: si dos tags gestionados por el agente terminan
 * con el mismo nombre, la reconciliación no puede distinguirlos con más
 * precisión que eso.
 */
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { tagmanager_v2 } from 'googleapis';
import { db } from '../db/client.js';
import { publishedEventsCatalog } from '../db/schema.js';
import { stripAgentPrefix, listAgentManagedEntities } from '../gtm/attribution.js';
import type { GtmClient, GtmPropertyRecord } from '../gtm/client.js';
import { getMostRecentApprovedPendingItemForEntity } from '../gtm/pending-items.js';
import { mapGtmParameters, type CatalogParameter } from '../gtm/parameter-mapper.js';
import { TRACKING_SDK_TAG_NAME } from '../gtm/tracking-sdk-install.js';
import { extractTagEventName } from '../gtm/tagging-style.js';
import { childLogger } from '../lib/logger.js';
import { eventConfigFingerprint } from './config-fingerprint.js';

const log = childLogger('catalog.reconcile');

interface ResolvedEvent {
  entityId: string;
  /**
   * Nombre del evento tal como llega a la plataforma. En una etiqueta de
   * plataforma (estilo nativo o destino del SDK) sale de sus parámetros (GA4
   * `eventName`, ver `extractTagEventName`); es lo que Monitoreo consulta en
   * GA4. Sin ese dato (Custom HTML del SDK, plantillas sin nombre literal) se
   * usa el nombre del tag, como siempre.
   */
  eventName: string;
  tagName: string;
  tagType: string | null;
  triggerName: string;
  triggerType: string | null;
  triggerCondition: string;
  triggerConditionDetail: string | null;
  parameters: CatalogParameter[];
  configFingerprint: string;
}

function findTrigger(
  version: tagmanager_v2.Schema$ContainerVersion,
  triggerId: string | undefined
): tagmanager_v2.Schema$Trigger | undefined {
  if (!triggerId) return undefined;
  return version.trigger?.find((t) => t.triggerId === triggerId);
}

/**
 * Detalle de la condición del activador. Con una sola clase de condición se
 * guarda la lista tal cual (la forma de siempre); con varias (activador nativo
 * con «habilitar cuando» y «se activa en»), un objeto por clase.
 */
function formatConditionDetail(conditions: Record<string, unknown>): string | null {
  const entries = Object.values(conditions);
  if (entries.length === 0) return null;
  return JSON.stringify(entries.length === 1 ? entries[0] : conditions);
}

/** Resuelve los tags gestionados por el agente que están activos en una versión dada, con su trigger asociado. */
async function resolveAgentManagedEventsInVersion(
  propertyAlias: string,
  version: tagmanager_v2.Schema$ContainerVersion
): Promise<ResolvedEvent[]> {
  const managedTags = await listAgentManagedEntities(propertyAlias, 'tag');
  const managedTagIds = new Set(managedTags.map((t) => t.gtmEntityId));

  const events: ResolvedEvent[] = [];
  for (const tag of version.tag ?? []) {
    if (!tag.tagId || !managedTagIds.has(tag.tagId)) continue;

    // El tag del SDK de tracking (gtm/tracking-sdk-install.ts) es
    // infraestructura, nunca un evento — no representa nada que el usuario
    // haya pedido trackear, así que nunca entra al Catálogo (y por lo tanto
    // tampoco a Monitoreo GA4, cuyo set de eventos sale de acá, ni al chat,
    // que arma su vocabulario de eventos a partir del catálogo). Pedido
    // explícito del usuario, 2026-09-14: "el SDK no debe aparecer en
    // catálogo, ni pendiente, ni monitoreo, ni chat, ni aprobación".
    if (stripAgentPrefix(tag.name ?? '') === TRACKING_SDK_TAG_NAME) continue;

    // Regla de producto "solo pasan los aprobados": los tags pausados en la versión (los que
    // quedaron inertes por QA no aprobado, ver src/approval/publish-split.ts)
    // NO se catalogan como 'active' — el catálogo es espejo de lo aprobado en
    // vivo. Si antes estaban activos y ahora quedaron pausados, la fila pasa a
    // 'rolled_back' (ver reconcileAfterPublish).
    if (tag.paused === true) continue;

    const trigger = findTrigger(version, tag.firingTriggerId?.[0]);
    const tagName = stripAgentPrefix(tag.name ?? tag.tagId);
    // Condición completa del activador: en uno nativo, además de `filter`
    // (se activa en…) puede haber `autoEventFilter` (habilitar cuando…).
    const conditions = trigger
      ? Object.fromEntries(
          (['customEventFilter', 'filter', 'autoEventFilter'] as const)
            .filter((key) => (trigger[key]?.length ?? 0) > 0)
            .map((key) => [key, trigger[key]])
        )
      : {};
    events.push({
      entityId: tag.tagId,
      eventName: extractTagEventName(tag) ?? tagName,
      tagName,
      tagType: tag.type ?? null,
      triggerName: trigger?.name ? stripAgentPrefix(trigger.name) : 'sin trigger asociado',
      triggerType: trigger?.type ?? null,
      triggerCondition: trigger?.type ?? 'desconocida',
      triggerConditionDetail: formatConditionDetail(conditions),
      parameters: mapGtmParameters(tag.parameter),
      configFingerprint: eventConfigFingerprint(tag, trigger),
    });
  }
  return events;
}

async function upsertActiveRow(input: {
  propertyAlias: string;
  event: ResolvedEvent;
  containerVersionId: string;
  approvedBy: string;
  publishedAt: Date;
}): Promise<void> {
  // Una sola fila 'active' por tag a la vez: si ya había una (de otra versión
  // anterior), se actualiza en vez de duplicarla — el catálogo muestra el
  // estado actual de cada evento, no un historial de filas por versión.
  const [existingActive] = await db
    .select()
    .from(publishedEventsCatalog)
    .where(
      and(
        eq(publishedEventsCatalog.propertyAlias, input.propertyAlias),
        eq(publishedEventsCatalog.tagName, input.event.tagName),
        eq(publishedEventsCatalog.status, 'active')
      )
    );

  // Evidencia del QA (REQUIREMENTS.md "④"/"⑤") — el intento APROBADO más
  // reciente y sin rechazo humano registrado para esta entidad, si existe
  // alguno (ver src/gtm/pending-items.ts, getMostRecentApprovedPendingItemForEntity).
  // La regla "solo pasan los aprobados" exige que una fila activa del catálogo
  // enlace evidencia aprobada: un run posterior `in_review` (por una
  // re-registración que nunca se publicó) no debe manchar lo que SÍ está en
  // vivo. Las capturas de pantalla en sí son efímeras (sesiones de Playwright,
  // ver src/browser/runner.ts) — esto enlaza al resultado persistido, no a una
  // imagen.
    const pendingItem = await getMostRecentApprovedPendingItemForEntity(input.propertyAlias, input.event.entityId);
  const qaEvidenceUrl = pendingItem ? `/api/pending-items/${pendingItem.id}/qa-result` : null;

  // Descripciones: una vez que existe una (sea porque la IA la escribió al
  // registrar el item para QA, o porque alguien la corrigió a mano desde
  // la UI), nunca se pisa en una republicación — la fila 'active' existente
  // es la fuente de verdad; recién si ahí no hay ninguna se usa la que
  // acaba de escribir la IA (mismo pendingItem que ya se buscó arriba para
  // qaEvidenceUrl, sin ninguna consulta nueva).
  const existingDescriptions = new Map<string, string>(
    ((existingActive?.parameters as CatalogParameter[] | undefined) ?? [])
      .filter((parameter) => parameter.description)
      .map((parameter) => [parameter.name, parameter.description!])
  );
  const parameterDescriptions = pendingItem?.parameterDescriptions ?? {};
  const parameters: CatalogParameter[] = input.event.parameters.map((parameter) => {
    const description = existingDescriptions.get(parameter.name) ?? parameterDescriptions[parameter.name];
    return description ? { ...parameter, description } : parameter;
  });

  const values = {
    eventName: input.event.eventName,
    tagName: input.event.tagName,
    tagType: input.event.tagType,
    triggerName: input.event.triggerName,
    triggerType: input.event.triggerType,
    triggerCondition: input.event.triggerCondition,
    triggerConditionDetail: input.event.triggerConditionDetail,
    parameters,
    status: 'active' as const,
    containerVersionId: input.containerVersionId,
    publishedAt: input.publishedAt,
    approvedBy: input.approvedBy,
    qaEvidenceUrl,
    configFingerprint: input.event.configFingerprint,
  };

  if (existingActive) {
    await db.update(publishedEventsCatalog).set(values).where(eq(publishedEventsCatalog.id, existingActive.id));
    return;
  }

  await db.insert(publishedEventsCatalog).values({
    id: randomUUID(),
    propertyAlias: input.propertyAlias,
    ...values,
  });
}

/** Tras un gtm_publish_version() normal: los eventos gestionados por el agente activos en la nueva versión pasan a 'active'. */
export async function reconcileAfterPublish(
  client: GtmClient,
  property: GtmPropertyRecord,
  containerVersionId: string,
  approvedBy: string
): Promise<void> {
  const version = await client.getVersion(property, containerVersionId);
  const events = await resolveAgentManagedEventsInVersion(property.alias, version);
  const publishedAt = new Date();

  for (const event of events) {
    await upsertActiveRow({ propertyAlias: property.alias, event, containerVersionId, approvedBy, publishedAt });
  }

  // Regla "solo pasan los aprobados": las filas que estaban 'active' y cuyo tag
  // quedó pausado en la nueva versión (o dejó de estar en ella) pasan a
  // 'rolled_back' — el catálogo es espejo de lo aprobado en vivo, y una fila
  // activa nunca referencia un evento que no está disparando. Trazabilidad,
  // nunca se borra; al re-aprobar y re-publicar vuelve a 'active'.
  const liveTagNames = new Set(events.map((event) => event.tagName));
  const currentlyActive = await db
    .select()
    .from(publishedEventsCatalog)
    .where(and(eq(publishedEventsCatalog.propertyAlias, property.alias), eq(publishedEventsCatalog.status, 'active')));
  for (const row of currentlyActive) {
    if (liveTagNames.has(row.tagName)) continue;
    await db.update(publishedEventsCatalog).set({ status: 'rolled_back' }).where(eq(publishedEventsCatalog.id, row.id));
  }

  log.info(
    { propertyAlias: property.alias, containerVersionId, eventCount: events.length },
    'catálogo reconciliado tras publicación'
  );
}

/**
 * Tras un gtm_rollback_to_version(): los 3 pasos de ARCHITECTURE.md 17.3 —
 * 1) leer entidades activas en la versión restaurada, 2) compararlas contra
 * agent_managed_entities, 3) las presentes pasan a 'active' en la versión
 * restaurada; las que estaban 'active' en otra versión pero no están en la
 * restaurada pasan a 'rolled_back' (nunca se borran).
 */
export async function reconcileAfterRollback(
  client: GtmClient,
  property: GtmPropertyRecord,
  targetVersionId: string,
  approvedBy: string
): Promise<void> {
  const version = await client.getVersion(property, targetVersionId);
  const events = await resolveAgentManagedEventsInVersion(property.alias, version);
  const restoredTagNames = new Set(events.map((e) => e.tagName));
  const publishedAt = new Date();

  for (const event of events) {
    await upsertActiveRow({
      propertyAlias: property.alias,
      event,
      containerVersionId: targetVersionId,
      approvedBy,
      publishedAt,
    });
  }

  const currentlyActive = await db
    .select()
    .from(publishedEventsCatalog)
    .where(and(eq(publishedEventsCatalog.propertyAlias, property.alias), eq(publishedEventsCatalog.status, 'active')));

  for (const row of currentlyActive) {
    if (row.containerVersionId === targetVersionId) continue; // ya reconciliada arriba
    if (restoredTagNames.has(row.tagName)) continue; // sigue presente, no se toca
    await db.update(publishedEventsCatalog).set({ status: 'rolled_back' }).where(eq(publishedEventsCatalog.id, row.id));
  }

  log.info(
    { propertyAlias: property.alias, targetVersionId, eventCount: events.length },
    'catálogo reconciliado tras rollback'
  );
}
