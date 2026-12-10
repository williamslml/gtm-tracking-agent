/**
 * Rutas del sandbox para pendientes, QA, aprobación, publicación, rollback, historial y contratos de evento.
 */
import type { EventContract, PropertyRole, RunQaResponse } from '../types';
import { DEMO_WORKSPACE_ID, emptyContainerState } from '../demo-seed';
import { state } from './store';
import { type DemoRequest, UNHANDLED } from './request';
import { PROPERTY_ROLE_RANK, daysUntilPublishHistoryDeletion, workspaceDiffFor, syncPauseStateForDemo, ensureArray, nextContainerVersionId, reconcileCatalogForTagsInContainer } from './helpers';

/** Pendientes, QA, aprobación, publicación, rollback, rechazos e historial de una propiedad. */
export function handlePropertyApproval({ method, query, body, seg }: DemoRequest): unknown {
  if (seg[0] !== 'properties' || !seg[1]) return UNHANDLED;
  const alias = decodeURIComponent(seg[1]);

  // GET /properties/:alias/workspaces
  if (method === 'GET' && seg[2] === 'workspaces') return state.workspaces[alias] ?? [];

  // GET /properties/:alias/my-role — Fase 5 de la auditoría del sandbox: antes
  // devolvía 'admin' fijo, desenganchado de `accessGrants` (la lista que sí
  // lee el panel de Miembros) — ahora deriva del grant placeholder
  // 'demo-user' sembrado en el estado (ver la nota en el seed de
  // accessGrants), así los dos quedan consistentes entre sí. El sandbox
  // nunca finge la sesión real (ver cabecera del archivo): esto es el rol
  // que la SESIÓN real tendría sobre esta propiedad demo, no una lectura de
  // Better Auth — sigue siendo 'admin' salvo que se edite el seed a mano.
  if (method === 'GET' && seg[2] === 'my-role') {
    const grant = ensureArray(state.accessGrants, alias).find((g) => g.userId === 'demo-user');
    return { role: (grant?.role ?? 'admin') as PropertyRole };
  }

  // GET /properties/:alias/pending-items?workspaceId=... — el sandbox tiene un
  // solo workspace por propiedad, pero filtra igual que el backend real
  // (src/approval/routes.ts): con workspaceId ajeno no se trae item alguno.
  if (method === 'GET' && seg[2] === 'pending-items' && seg.length === 3) {
    const workspaceId = query.get('workspaceId');
    const items = ensureArray(state.pendingItems, alias);
    return workspaceId ? items.filter((item) => item.workspaceId === workspaceId) : items;
  }

  // Espelo de src/qa/routes.ts (regla "solo pasan los aprobados"): "Run QA"
  // vuelve a encolar no solo los 'pending' sino también los 'in_review' y
  // los rechazados — es la única vía manual para que algo que quedó en
  // revisión o fue rechazado por un humano vuelva a intentarlo. Un item
  // 'approved' sin rechazo no se re-encola acá. Al encolar se levanta la
  // marca rejectedAt/rejectedNote del lote, igual que el backend.
  if (method === 'POST' && seg[2] === 'pending-items' && seg[3] === 'run-qa') {
    // Espejo de src/qa/routes.ts (regla "solo pasan los aprobados"): solo
    // tags — las piezas (triggers/variables) no tienen QA propio
    // Re-corre 'pending', 'in_review' y
    // rechazados. Un item 'approved' sin rechazo no se vuelve a encolar.
    // `itemIds` (FAB "Ejecutar" del Panel de Pendientes, selección por
    // checkbox) acota el lote sin relajar la elegibilidad — mismo criterio
    // que el backend real.
    const itemIds = body?.itemIds as string[] | undefined;
    const workspaceId = query.get('workspaceId') ?? (typeof body?.workspaceId === 'string' ? body.workspaceId : null);
    const eligible = ensureArray(state.pendingItems, alias).filter(
      (item) =>
        (!workspaceId || item.workspaceId === workspaceId) &&
        item.entityType === 'tag' &&
        (item.qaStatus === 'pending' ||
          item.qaStatus === 'in_review' ||
          item.qaStatus === 'manual_required' ||
          item.rejectedAt !== null)
    );
    const items = itemIds ? eligible.filter((item) => itemIds.includes(item.id)) : eligible;
    for (const item of items) {
      item.rejectedAt = null;
      item.rejectedNote = null;
      item.qaStatus = 'approved';
      // Espejo de src/qa/routes.ts: aprobar setea reviewedAt (la "Fecha de
      // revisión" del Panel de Aprobación) — antes quedaba null para items
      // corridos dentro de la sesión de sandbox.
      item.reviewedAt = new Date().toISOString();
      item.lastQaResult = { reason: 'El evento esperado llegó al dataLayer.' };
    }
    // Fase 5 de la auditoría del sandbox: el backend real crea una versión de
    // verdad al aprobar por QA (y de la propiedad pareja si hay contrato) —
    // el sandbox sigue síncrono (simplificación aceptada, ver §6) pero ya
    // no deja `containerVersionId: null`: usa el mismo número determinístico
    // que vería `POST /versions` si se publicara ahora mismo.
    const response: RunQaResponse = {
      containerVersionId: items.length > 0 ? nextContainerVersionId(alias) : null,
      queued: items.length,
    };
    return response;
  }

  // POST /properties/:alias/pending-items/:id/manual-preview-opened — QA
  // manual real (botón "Abrir QA manual" en un item `manual_required`,
  // ARCHITECTURE.md 7.7/7.8, corregido tras auditoría). Idéntico al
  // backend real: no corre nada, solo deja constancia de quién y cuándo
  // abrió el link — el link en sí lo arma y lo abre el propio navegador
  // (manual-qa-link.ts), nunca pasa por acá.
  if (method === 'POST' && seg[2] === 'pending-items' && seg[3] && seg[4] === 'manual-preview-opened') {
    const itemId = seg[3];
    const item = Object.values(state.pendingItems)
      .flat()
      .find((candidate) => candidate.id === itemId);
    if (!item) throw new Error(`"${itemId}" no pertenece a la propiedad "${alias}".`);
    item.manualPreviewResult = null;
    item.manualPreviewAt = new Date().toISOString();
    item.manualPreviewBy = 'demo@ejemplo.com';
    return { recorded: true };
  }

  // POST /properties/:alias/pending-items/:id/approve-manually — escape
  // valve de `manual_required` (ARCHITECTURE.md 7.9), espejo de
  // approveManually (src/gtm/pending-items.ts). Chequea rol server-side
  // (mismo criterio que `authorize(request, propertyAlias, 'approver')`
  // en el backend real) — antes esto confiaba solo en que el frontend
  // ocultara el botón, así que una llamada directa a la ruta (bypaseando
  // la UI) pasaba en el sandbox aunque el rol real fuera viewer/editor.
  // La nota sigue siendo obligatoria, mismo criterio que el backend real.
  if (method === 'POST' && seg[2] === 'pending-items' && seg[3] && seg[4] === 'approve-manually') {
    const itemId = seg[3];
    const grant = ensureArray(state.accessGrants, alias).find((g) => g.userId === 'demo-user');
    const role = grant?.role ?? 'admin';
    if (PROPERTY_ROLE_RANK[role] < PROPERTY_ROLE_RANK.approver) {
      throw new Error(`No tienes permiso suficiente sobre "${alias}". Necesitas ser aprobador o administrador.`);
    }
    const note = typeof body?.note === 'string' ? body.note.trim() : '';
    if (!note) throw new Error('La nota es obligatoria.');
    const item = ensureArray(state.pendingItems, alias).find((candidate) => candidate.id === itemId);
    if (!item) throw new Error(`No existe el pending item "${itemId}" en "${alias}".`);
    if (item.qaStatus !== 'manual_required') {
      throw new Error('Este tag ya no está en revisión manual, así que no se puede aprobar aquí.');
    }
    item.qaStatus = 'approved';
    item.reviewedAt = new Date().toISOString();
    item.manualApprovalNote = note;
    item.manualApprovedBy = 'demo@ejemplo.com';
    item.manualApprovedAt = new Date().toISOString();
    return { approved: true };
  }

  // GET /properties/:alias/diff?workspaceId=...
  if (method === 'GET' && seg[2] === 'diff') return workspaceDiffFor(alias);

  // "Solo pasan los aprobados" (espejo de src/approval/publish-split.ts en la
  // demo): al pedir una versión para aprobar, los tags con pending item NO
  // aprobado (o NO seleccionados por checkbox) quedan pausados en el workspace
  // (inertes en la próxima versión) y los aprobados que estuvieran pausados
  // por el agente se des-pausan. Los tags sin pending item se dejan como
  // están (legado/adoptado: publicables).
  if (method === 'POST' && seg[2] === 'versions') {
    syncPauseStateForDemo(alias, body?.itemIds as string[] | undefined);
    // Versión determinística e incremental (máximo histórico + 1), no un
    // id aleatorio — producción usa la numeración real de GTM y el historial
    // y el catálogo deben poder correlacionar la misma versión.
    return { containerVersionId: nextContainerVersionId(alias) };
  }

  // POST /properties/:alias/publish
  if (method === 'POST' && seg[2] === 'publish') {
    const containerVersionId = String(body?.containerVersionId ?? '0');
    const history = ensureArray(state.publishHistory, alias);
    history.unshift({
      id: `publish-demo-${Date.now()}`,
      propertyAlias: alias,
      containerVersionId,
      publishedAt: new Date().toISOString(),
      approvedBy: 'demo@ejemplo.com',
      isRollback: false,
      rolledBackFromVersionId: null,
      deletedAt: null,
      daysUntilDeletion: null,
    });
    // Publicar promueve el workspace a estado "live" — el diff deja de mostrar
    // cambios (mismo efecto real de src/approval/routes.ts al publicar). El
    // "live" anterior se guarda en una pila para que un rollback lo restaure
    // (y una pila paralela con su número de versión).
    ensureArray(state.liveHistory, alias).push(state.liveContainers[alias]);
    ensureArray(state.liveVersionHistory, alias).push(state.liveVersionIds[alias] ?? '0');
    state.liveContainers[alias] = structuredClone(state.workspaceContainers[alias]);
    state.liveVersionIds[alias] = containerVersionId;
    // El demo NO borra los pending items publicados: en producción la tabla
    // pending_items conserva los registros ya aprobados que forman parte de
    // la versión (ver src/approval/routes.ts), y borrarlos acá descuadraba el
    // sandbox de producción (bug de auditoría — Aprobación perdía el histórico).
    //
    // Reconciliación del catálogo (espejo de src/catalog/reconcile.ts,
    // reconcileAfterPublish): los tags activos (sin pausar) de la versión
    // publicada quedan 'active' en esa versión; los que estaban 'active' y
    // ya no están (o quedaron pausados) pasan a 'rolled_back'.
    reconcileCatalogForTagsInContainer(alias, state.workspaceContainers[alias], containerVersionId);
    return { published: true };
  }

  // POST /properties/:alias/folder-sync (PLAN carpeta GTM Tracking Agent + Sincronizar)
  // — espejo de findUnmanagedAgentEntities/cleanupDeletedManagedEntities:
  // acá no hay nada desactualizado que limpiar (la demo no simula borrados
  // a mano en GTM), así que `removedCount` siempre es 0.
  if (method === 'POST' && seg[2] === 'folder-sync' && seg.length === 3) {
    return { removedCount: 0, discovered: ensureArray(state.unmanagedAgentEntities, alias) };
  }

  // POST /properties/:alias/folder-sync/adopt — espejo de gtm_adopt_entity:
  // saca la entidad de "sin gestionar" (renombrarla/moverla a la carpeta
  // real de GTM no aplica en la demo, no hay contenedor real que tocar).
  if (method === 'POST' && seg[2] === 'folder-sync' && seg[3] === 'adopt') {
    const entityId = String(body?.entityId ?? '');
    const list = ensureArray(state.unmanagedAgentEntities, alias);
    state.unmanagedAgentEntities[alias] = list.filter((entity) => entity.entityId !== entityId);
    return { adopted: true };
  }

  // POST /properties/:alias/rollback
  if (method === 'POST' && seg[2] === 'rollback') {
    const targetVersionId = String(body?.targetVersionId ?? '0');
    // Fase 6 de la auditoría del sandbox ("segundo rollback consecutivo sin
    // efecto"): `liveHistory`/`liveVersionHistory` solo guardan el ESTADO
    // VIVO INMEDIATAMENTE ANTERIOR (una pila que cada `publish` empuja y
    // cada `rollback` saca) — el sandbox nunca guardó un snapshot de
    // contenido por cada versión histórica (a diferencia de GTM real, que
    // sí las retiene todas). Rollback a la versión YA vigente es siempre
    // un no-op válido (nada que restaurar); rollback a otra versión sin
    // ningún snapshot pendiente en la pila ya NO tiene de dónde sacar el
    // contenido real de esa versión — antes seguía de largo y dejaba
    // `liveVersionIds` apuntando a una versión cuyo contenido real nunca se
    // aplicó (número de versión y contenido en vivo quedaban
    // desincronizados). Mejor fallar claro (§8: "preferir neutro a
    // ficticio") que fingir un rollback que no ocurrió de verdad.
    if (targetVersionId !== (state.liveVersionIds[alias] ?? '0') && (state.liveHistory[alias]?.length ?? 0) === 0) {
      throw new Error(
        `No hay una copia guardada en el modo demo para revertir "${alias}" a la versión ${targetVersionId}. Solo se puede revertir la última publicación hecha en esta sesión.`
      );
    }
    const history = ensureArray(state.publishHistory, alias);
    history.unshift({
      id: `publish-demo-${Date.now()}`,
      propertyAlias: alias,
      containerVersionId: targetVersionId,
      publishedAt: new Date().toISOString(),
      approvedBy: 'demo@ejemplo.com',
      isRollback: true,
      // De QUÉ versión se hace rollback = la que estaba live antes de
      // restaurar (src/rollback/routes.ts registra esa versión). Antes el
      // sandbox copiaba targetVersionId → el historial mostraba un rollback
      // de una versión contra sí misma (bug de auditoría).
      rolledBackFromVersionId: state.liveVersionIds[alias] ?? null,
      deletedAt: null,
      daysUntilDeletion: null,
    });
    // Rollback restaura el "live" previo a la última publicación: el diff de
    // aprobación vuelve a mostrar los cambios revertidos, como en producción
    // al volver a una versión de contenedor anterior.
    const containerHistory = ensureArray(state.liveHistory, alias);
    const versionHistory = ensureArray(state.liveVersionHistory, alias);
    const previousLive = containerHistory.pop();
    const previousVersion = versionHistory.pop();
    if (previousLive) state.liveContainers[alias] = previousLive;
    state.liveVersionIds[alias] = previousVersion ?? targetVersionId;

    // Reconciliación del catálogo (espejo de src/catalog/reconcile.ts,
    // reconcileAfterRollback) — POR CONTENIDO de la versión restaurada, no
    // por versionId: las filas cuyo tag sigue presente en la restaurada
    // quedan 'active' en esa versión; las que estaban 'active' y ya no están
    // pasan a 'rolled_back' (trazabilidad, nunca se borran).
    const restored = state.liveContainers[alias] ?? emptyContainerState();
    reconcileCatalogForTagsInContainer(alias, restored, targetVersionId);
    return { published: true };
  }

  // GET /properties/:alias/event-contracts
  if (method === 'GET' && seg[2] === 'event-contracts') return ensureArray(state.eventContracts, alias);

  // GET /properties/:alias/rejections
  if (method === 'GET' && seg[2] === 'rejections') return ensureArray(state.rejections, alias);

  // POST /properties/:alias/reject
  if (method === 'POST' && seg[2] === 'reject') {
    const list = ensureArray(state.rejections, alias);
    const id = `rejection-demo-${Date.now()}`;
    list.unshift({
      id,
      propertyAlias: alias,
      workspaceId: String(body?.workspaceId ?? DEMO_WORKSPACE_ID),
      rejectedBy: 'demo@ejemplo.com',
      rejectedAt: new Date().toISOString(),
      note: typeof body?.note === 'string' ? body.note : null,
    });
    // Espejo de src/approval/routes.ts: marca rechazados los pending items
    // del workspace (solo los seleccionados si vienen itemIds, si no todos).
    const itemIds = body?.itemIds as string[] | undefined;
    const items = ensureArray(state.pendingItems, alias);
    for (const item of items) {
      if (itemIds ? itemIds.includes(item.id) : true) {
        item.rejectedAt = new Date().toISOString();
        item.rejectedNote = typeof body?.note === 'string' ? body.note : null;
      }
    }
    return { id };
  }

  // GET /properties/:alias/publish-history
  if (method === 'GET' && seg[2] === 'publish-history') {
    return ensureArray(state.publishHistory, alias).map((entry) => ({
      ...entry,
      daysUntilDeletion: entry.deletedAt ? daysUntilPublishHistoryDeletion(entry.deletedAt) : null,
    }));
  }

  // POST/DELETE /properties/:alias/publish-history/:id/deletion-request
  if (seg[2] === 'publish-history' && seg[3] && seg[4] === 'deletion-request') {
    const history = ensureArray(state.publishHistory, alias);
    const entry = history.find((row) => row.id === seg[3]);
    if (!entry) throw new Error(`Versión "${seg[3]}" no encontrada en el historial de "${alias}"`);
    if (method === 'POST') {
      if (history[0]?.id === entry.id) throw new Error('No se puede eliminar la versión vigente del historial');
      entry.deletedAt = entry.deletedAt ?? new Date().toISOString();
      return { deletedAt: entry.deletedAt, daysUntilDeletion: daysUntilPublishHistoryDeletion(entry.deletedAt) };
    }
    if (method === 'DELETE') {
      if (!entry.deletedAt) throw new Error(`La versión "${seg[3]}" no tiene un borrado pendiente`);
      entry.deletedAt = null;
      return { cancelled: true as const };
    }
  }
  return UNHANDLED;
}

/** Confirmación de contratos de evento. */
export function handleEventContracts({ method, pathname, body }: DemoRequest): unknown {
  // POST /event-contracts — confirmación humana de un contrato de evento cruzado
  // (use-event-contracts.ts, src/gtm/event-contracts-routes.ts): valida lo
  // mínimo igual que el backend y lo registra en la emisora y la receptora
  // (producción lo resuelve por OR de ambas columnas en el GET).
  if (method === 'POST' && pathname === '/event-contracts') {
    const eventName = typeof body?.eventName === 'string' ? body.eventName.trim() : '';
    const emitterProperty = typeof body?.emitterProperty === 'string' ? body.emitterProperty : '';
    const emitterItemId = typeof body?.emitterItemId === 'string' ? body.emitterItemId : '';
    const receiverProperty = typeof body?.receiverProperty === 'string' ? body.receiverProperty : '';
    const receiverItemId = typeof body?.receiverItemId === 'string' ? body.receiverItemId : '';
    const mechanism = body?.mechanism;
    if (!eventName || !emitterProperty || !receiverProperty || !emitterItemId || !receiverItemId) {
      throw new Error('Faltan campos obligatorios para registrar el contrato de evento.');
    }
    if (emitterProperty === receiverProperty) {
      throw new Error('El emisor y el receptor tienen que ser propiedades distintas');
    }
    if (
      !state.properties.some((p) => p.alias === emitterProperty) ||
      !state.properties.some((p) => p.alias === receiverProperty)
    ) {
      throw new Error('El emisor o el receptor no es una propiedad conectada');
    }
    // Fase 5 de la auditoría del sandbox: espejo de assertItemBelongsToProperty
    // en src/gtm/event-contracts-routes.ts — nunca confiar en que
    // emitterProperty/receiverProperty del body coincida solo porque el
    // cliente lo dice, hay que confirmar que ESE pending item es de verdad de
    // esa propiedad.
    if (!(state.pendingItems[emitterProperty] ?? []).some((item) => item.id === emitterItemId)) {
      throw new Error(`El item emisor no pertenece a la propiedad "${emitterProperty}"`);
    }
    if (!(state.pendingItems[receiverProperty] ?? []).some((item) => item.id === receiverItemId)) {
      throw new Error(`El item receptor no pertenece a la propiedad "${receiverProperty}"`);
    }
    if (mechanism !== 'dataLayer' && mechanism !== 'postMessage' && mechanism !== 'server_side') {
      throw new Error('Mecanismo de envío no soportado');
    }
    const contract: EventContract = {
      id: `contract-demo-${Date.now()}`,
      eventName,
      emitterProperty,
      emitterItemId,
      receiverProperty,
      receiverItemId,
      parametersSchema: (body?.parametersSchema as Record<string, unknown> | undefined) ?? {},
      mechanism,
    };
    const emitterList = ensureArray(state.eventContracts, emitterProperty);
    const receiverList = ensureArray(state.eventContracts, receiverProperty);
    if (emitterList.some((c) => c.eventName === eventName && c.receiverProperty === receiverProperty)) {
      throw new Error(`Ya existe un contrato de "${eventName}" hacia "${receiverProperty}"`);
    }
    emitterList.push(contract);
    if (emitterList !== receiverList) receiverList.push(contract);
    return { id: contract.id };
  }
  return UNHANDLED;
}

/** Resultado de QA de un item. */
export function handleQaResult({ method, seg }: DemoRequest): unknown {
  // GET /pending-items/:id/qa-result — el Catálogo llega con ids de `qaResults`
  // (pending-demo-qa-*) y el panel de Pendientes con ids de `pendingItems`
  // (pending-demo-*) — se resuelven ambos, espejo del backend real
  // (src/qa/routes.ts GET /api/pending-items/:id/qa-result, que devuelve
  // { itemId, entityName, qaStatus, lastQaResult, qaSpec } desde el propio item).
  if (method === 'GET' && seg[0] === 'pending-items' && seg[1] && seg[2] === 'qa-result') {
    const id = seg[1];
    const direct = state.qaResults[id];
    if (direct) return direct;
    const pendingItem = Object.values(state.pendingItems)
      .flat()
      .find((item) => item.id === id);
    if (pendingItem) {
      return {
        itemId: pendingItem.id,
        entityName: pendingItem.entityName,
        qaStatus: pendingItem.qaStatus,
        lastQaResult: pendingItem.lastQaResult,
        rejectedAt: pendingItem.rejectedAt ?? null,
        rejectedNote: pendingItem.rejectedNote ?? null,
        qaSpec: pendingItem.qaSpec ?? null,
        manualPreviewResult: pendingItem.manualPreviewResult ?? null,
        manualPreviewAt: pendingItem.manualPreviewAt ?? null,
        manualPreviewBy: pendingItem.manualPreviewBy ?? null,
        manualApprovalNote: pendingItem.manualApprovalNote ?? null,
        manualApprovedBy: pendingItem.manualApprovedBy ?? null,
        manualApprovedAt: pendingItem.manualApprovedAt ?? null,
      };
    }
    throw new Error(`No hay resultado de QA para "${id}"`);
  }
  return UNHANDLED;
}
