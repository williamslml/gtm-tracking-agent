/**
 * Detecta cuándo TODO lo pendiente de un workspace terminó su QA (nada en
 * 'pending') y dispara el aviso de "cambios listos para aprobar" — gap real
 * cerrado (pedido explícito del usuario): `sendApprovalReadyEmail`
 * (src/notifications/service.ts) ya existía, pero nada del código lo
 * llamaba todavía.
 *
 * Se llama desde `runQaForPendingItem` (src/qa/inngest-functions.ts) por
 * cada item que esa invocación tocó — el propio y, con QA cruzado entre 2
 * contenedores (ARCHITECTURE.md 12.3/12.5), también el item "pareja", que
 * `runQaCycleForItem` ya persiste en la MISMA invocación aunque no dispare
 * su propia (ver el comentario grande en run-qa-cycle.ts). Por eso el
 * chequeo corre siempre, incluso si el item primario todavía va a
 * reintentar — son items independientes, y el pareja puede haber sido justo
 * lo último que faltaba de SU workspace. Esta función es un no-op seguro
 * mientras ese workspace todavía tenga algo en 'pending', así que llamarla
 * de más nunca manda un aviso de más.
 *
 * Solo el item que hace bajar la cuenta de pendientes a cero termina
 * mandando el aviso: el resto del workspace ya había terminado antes, así
 * que no se repite por cada uno. Mejor esfuerzo, no exactamente-una-vez — si
 * dos items del mismo workspace terminan en el mismo instante, en teoría
 * podrían pisarse la lectura de "cuántos quedan pendientes" y ninguno mandar
 * el aviso; mismo criterio de "mejor esfuerzo" que ya se usa en el resto del
 * proyecto para este tipo de carrera rara, no vale la pena un lock solo
 * para esto.
 *
 * Va a cada usuario con rol approver+ sobre la propiedad (no solo a quien
 * disparó el QA) — cualquiera de ellos puede entrar a aprobar. Cada envío
 * respeta la preferencia individual de esa persona: `sendApprovalReadyEmail`
 * ya chequea `notifyApprovalReady` antes de mandar nada.
 */
import {
  getPendingItem,
  getQaNotifiedSignature,
  listPendingItemsForWorkspace,
  setQaNotifiedSignature,
} from '../gtm/pending-items.js';
import { listPropertyAccessGrants, PROPERTY_ROLE_RANK } from '../access/property-access.js';
import { sendApprovalReadyEmail, type QASummary } from '../notifications/service.js';
import { childLogger } from '../lib/logger.js';

const log = childLogger('qa.approval-ready-detector');

export async function notifyIfWorkspaceQaComplete(pendingItemId: string): Promise<void> {
  const item = await getPendingItem(pendingItemId);
  // Filas de antes de que existiera esta columna (ver DATABASE.md) — sin
  // propertyAlias no hay forma real de saber a quién avisarle.
  if (!item.propertyAlias) return;

  const items = await listPendingItemsForWorkspace(item.propertyAlias, item.workspaceId);
  // `paused` también bloquea: un item pausado por el gate de aprobados significa
  // que el lote todavía no está listo para revisar (auditoría 2026-09-19).
  if (items.length === 0 || items.some((row) => row.qaStatus === 'pending' || row.qaStatus === 'paused')) return;

  // Idempotencia: el aviso se manda sólo cuando cambia el conjunto de items
  // resueltos. Antes, cada re-corrida sobre un workspace ya resuelto reenviaba el
  // email a todos los approver+ y listaba aprobados históricos (auditoría
  // 2026-09-19). La firma se guarda en la propiedad porque el workspace rota.
  // La firma incluye el ESTADO de cada item, no solo su id: si un re-run pasa un
  // item de `in_review` a `approved` (mismos ids), el conjunto cambió y hay que
  // volver a avisar (auditoría 2026-09-19).
  const firma = items
    .map((row) => `${row.id}:${row.qaStatus}`)
    .sort()
    .join(',');
  if ((await getQaNotifiedSignature(item.propertyAlias)) === firma) {
    log.info(
      { propertyAlias: item.propertyAlias, workspaceId: item.workspaceId },
      'el lote ya se había avisado: no se reenvía el email'
    );
    return;
  }

  const summary: QASummary = {
    approved: items.filter((row) => row.qaStatus === 'approved').map((row) => row.entityName),
    inReview: items.filter((row) => row.qaStatus === 'in_review').map((row) => row.entityName),
  };
  if (summary.approved.length === 0 && summary.inReview.length === 0) return;

  const approvers = (await listPropertyAccessGrants(item.propertyAlias)).filter(
    (grant) => PROPERTY_ROLE_RANK[grant.role] >= PROPERTY_ROLE_RANK.approver
  );
  if (approvers.length === 0) {
    log.warn(
      { propertyAlias: item.propertyAlias, workspaceId: item.workspaceId },
      'QA del workspace terminó pero no hay ningún approver+ para avisarle'
    );
    return;
  }

  await Promise.all(approvers.map((approver) => sendApprovalReadyEmail(approver.userId, item.workspaceId, summary)));
  // Recién después de avisar se guarda el cursor: si el envío falla, el próximo
  // cierre de QA vuelve a intentarlo.
  await setQaNotifiedSignature(item.propertyAlias, firma);
}
