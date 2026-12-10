/**
 * Endpoints del Panel de pendientes — ver REQUIREMENTS.md sección 1.5, "③":
 * lista de todo lo acumulado en el workspace activo con su estado
 * individual, y un botón para disparar manualmente la corrida de QA sobre
 * todo lo pendiente.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { resolveWorkspaceId } from '../gtm/workspace-resolution.js';
import { gtm_create_version } from '../mcp/tools/gtm.tools.js';
import {
  approveManually,
  getPendingItem,
  listPendingItemsForWorkspace,
  recordManualPreviewResult,
} from '../gtm/pending-items.js';
import { findConfirmedContractForItem } from '../gtm/contracts.js';
import { enqueueQaItem } from './enqueue.js';
import { authorize } from '../lib/authorize.js';
import { AppError } from '../lib/errors.js';
import type { QaItemRequestedEventData } from './inngest-functions.js';
import { db } from '../db/client.js';
import { pendingItems } from '../db/schema.js';

/** `itemIds` opcional: ejecutar solo esos pending items en vez de todo el workspace (Panel de Pendientes, selección por checkbox). */
const runQaBodySchema = z.object({ workspaceId: z.string().optional(), itemIds: z.array(z.string()).optional() });

/** "Aprobar manualmente" (ARCHITECTURE.md 7.9) exige un motivo — a diferencia del rechazo, acá SIEMPRE hace falta dejar constancia de qué vio el humano, porque esto sobreescribe una señal mecánica (Playwright bloqueado) con un juicio humano. */
const approveManuallyBodySchema = z.object({ note: z.string().trim().min(1, 'La nota es obligatoria.') });

export function registerPendingItemsRoutes(app: FastifyInstance): void {
  app.get<{ Params: { propertyAlias: string }; Querystring: { workspaceId?: string } }>(
    '/api/properties/:propertyAlias/pending-items',
    async (request) => {
      const { propertyAlias } = request.params;
      await authorize(request, propertyAlias, 'viewer');
      const workspaceId = await resolveWorkspaceId(propertyAlias, request.query.workspaceId);
        return listPendingItemsForWorkspace(propertyAlias, workspaceId);
    }
  );

  /**
   * La "evidencia del QA" que piden REQUIREMENTS.md "④"/"⑤" — el resultado
   * real de la última corrida (`lastQaResult`). `discoveryScreenshot` NO es
   * evidencia de QA: es la foto tomada al DESCUBRIR el elemento
   * (browser_find_element o browser_request_manual_pick, purpose
   * 'discover'), ver gtm/discovery-screenshot.ts — se expone acá solo
   * porque esta es la vista de detalle del item, no porque la generó este
   * ciclo. `published_events_catalog.qaEvidenceUrl` apunta acá (ver
   * src/catalog/reconcile.ts).
   *
   * `pending_items.propertyAlias` se agregó específicamente para poder
   * autorizar acá (antes solo guardaba workspaceId, que no resuelve a
   * ninguna propiedad para un workspace aislado — ver DATABASE.md). Filas
   * de antes de esa columna quedan con propertyAlias null: no hay forma
   * real de saber de qué propiedad eran, así que ahí sólo se exige sesión
   * (no se puede autorizar por algo que no se puede determinar) — para
   * cualquier item nuevo, `gtm_register_pending_item` siempre la completa.
   */
  app.get<{ Params: { id: string } }>('/api/pending-items/:id/qa-result', async (request) => {
    const item = await getPendingItem(request.params.id);
    if (item.propertyAlias) {
      await authorize(request, item.propertyAlias, 'viewer');
    } else {
      // Fail-closed: una fila legacy sin alias no se puede autorizar por propiedad,
      // y antes alcanzaba con tener sesión (cualquier organización podía leer la
      // evidencia conociendo el UUID). Ahora se niega (auditoría 2026-09-19).
      throw new AppError(
        'VALIDATION_ERROR',
        'Este tag no tiene una propiedad asociada, así que no se puede mostrar su evidencia. Vuelve a registrar el tag para verla.'
      );
    }
    return {
      itemId: item.id,
      entityName: item.entityName,
      qaStatus: item.qaStatus,
      lastQaResult: item.lastQaResult,
      // "Rechazado" del Detalle de Validación — marca del POST /reject,
      // independiente de qa_status (ver src/approval/routes.ts).
      rejectedAt: item.rejectedAt,
      rejectedNote: item.rejectedNote,
      // El spec (interacciones + evento esperado) que efectivamente se corrió —
      // base real del timeline de DebugView (Panel de Pendientes), nunca inventado.
      qaSpec: item.qaSpec,
      // Auditoría de Preview 1 manual y de la aprobación manual (ARCHITECTURE.md
      // 7.8/7.9) — null en items que nunca pasaron por ninguna de las dos.
      manualPreviewResult: item.manualPreviewResult,
      manualPreviewAt: item.manualPreviewAt,
      manualPreviewBy: item.manualPreviewBy,
      manualApprovalNote: item.manualApprovalNote,
      manualApprovedBy: item.manualApprovedBy,
      manualApprovedAt: item.manualApprovedAt,
      discoveryScreenshot: item.discoveryScreenshot,
    };
  });

  /**
   * Crea una versión real (necesaria para ligar el environment de QA, ver
   * ARCHITECTURE.md sección 7) y encola un evento por item 'pending' para
   * que el bucle de reintento de Inngest (src/qa/inngest-functions.ts) los
   * corra de forma asíncrona — no bloquea el request esperando a que
   * Playwright termine, sea 1 item o 20.
   */
  app.post<{ Params: { propertyAlias: string }; Body: unknown }>(
    '/api/properties/:propertyAlias/pending-items/run-qa',
    async (request) => {
      const { propertyAlias } = request.params;
      await authorize(request, propertyAlias, 'editor');
      const { workspaceId: override, itemIds } = runQaBodySchema.parse(request.body ?? {});
      const workspaceId = await resolveWorkspaceId(propertyAlias, override);

      // Acción manual (FAB "Ejecutar" del panel). Regla de producto
      // "solo pasan los aprobados": re-corre no solo los 'pending' sino también
      // los 'in_review', los 'manual_required' (bloqueo externo detectado —
      // ver classifyFailure/'external_block' — un humano ya resolvió lo que
      // sea y quiere que se vuelva a intentar) y los rechazados (rejectedAt
      // seteado) — es la única vía para que QA corrija algo que quedó en
      // revisión, bloqueado, o fue rechazado por un humano. Un item
      // 'approved' sin rechazo no se vuelve a encolar acá.
      // `itemIds` (selección por checkbox en la tabla) acota el lote sin
      // relajar la elegibilidad — nunca fuerza a encolar algo no elegible.
        const eligible = (await listPendingItemsForWorkspace(propertyAlias, workspaceId)).filter(
        (item) =>
          item.entityType === 'tag' &&
          (item.qaStatus === 'pending' ||
            item.qaStatus === 'in_review' ||
            item.qaStatus === 'manual_required' ||
            // Un item APROBADO y después rechazado NO se re-encola por acá: el
            // rechazo es el veto de un approver, y re-correr QA lo limpiaba sin
            // cambiar el estado (el compare-and-set de `approved` bloquea el
            // update), así que el item volvía a quedar publicable con QA viejo
            // (auditoría 2026-09-19).
            (item.rejectedAt !== null && item.qaStatus !== 'approved'))
      );
      const items = itemIds ? eligible.filter((item) => itemIds.includes(item.id)) : eligible;
      if (items.length === 0) {
        return { containerVersionId: null, queued: 0 };
      }

      // La marca "Rechazado" se levanta RECIÉN cuando el item queda encolado (más
      // abajo): antes se limpiaba acá, antes de crear la versión, así que un fallo
      // de versionado o de encolado dejaba al humano sin la marca y sin QA
      // corriendo (auditoría 2026-09-19).

      const { containerVersionId } = await gtm_create_version(propertyAlias, workspaceId, `agent-qa-${Date.now()}`);

      // Si el item es la mitad de un event_contracts CONFIRMADO, además de la
      // versión de arriba hace falta una versión real de la propiedad pareja
      // — sin esto `runQaCycleForItem` no tiene qué environment ligarle al
      // otro lado (ver ARCHITECTURE.md 12.3/12.5). Se autoriza `editor` sobre
      // la propiedad pareja explícitamente: disparar "Run QA" acá termina
      // creando una versión real y corriendo QA en ESA otra propiedad
      // también, y quien dispara puede no tener acceso a ella — nunca basta
      // con el `editor` ya chequeado sobre `propertyAlias`.
      const pairedVersionCache = new Map<string, Promise<string>>();
      function getOrCreatePairedVersion(pairedPropertyAlias: string): Promise<string> {
        let pending = pairedVersionCache.get(pairedPropertyAlias);
        if (!pending) {
          pending = (async () => {
            await authorize(request, pairedPropertyAlias, 'editor');
            const pairedWorkspaceId = await resolveWorkspaceId(pairedPropertyAlias);
            const { containerVersionId: pairedContainerVersionId } = await gtm_create_version(
              pairedPropertyAlias,
              pairedWorkspaceId,
              `agent-qa-${Date.now()}`
            );
            return pairedContainerVersionId;
          })();
          pairedVersionCache.set(pairedPropertyAlias, pending);
        }
        return pending;
      }

      let queued = 0;
      await Promise.all(
        items.map(async (item) => {
          const contract = await findConfirmedContractForItem(item.id);
          let pairedItem: QaItemRequestedEventData['pairedItem'];
          if (contract) {
            const isEmitter = contract.emitterItemId === item.id;
            const pairedPropertyAlias = isEmitter ? contract.receiverProperty : contract.emitterProperty;
            const pairedPendingItemId = isEmitter ? contract.receiverItemId! : contract.emitterItemId!;
            const pairedContainerVersionId = await getOrCreatePairedVersion(pairedPropertyAlias);
            pairedItem = {
              propertyAlias: pairedPropertyAlias,
              pendingItemId: pairedPendingItemId,
              containerVersionId: pairedContainerVersionId,
            };
          }

          try {
            await enqueueQaItem({ propertyAlias, pendingItemId: item.id, containerVersionId, pairedItem });
          } catch (error) {
            // Un encolado que falla no tumba el lote: se loguea y el item conserva
            // su marca de "Rechazado" (o su estado previo) para poder reintentar.
            request.log.warn({ err: error, itemId: item.id }, 'no se pudo encolar el QA del item');
            return;
          }
          // Encolado OK: recién acá se levanta la marca "Rechazado" del item.
          await db
            .update(pendingItems)
            .set({ rejectedAt: null, rejectedNote: null })
            .where(eq(pendingItems.id, item.id));
          queued += 1;
        })
      );

      return { containerVersionId, queued };
    }
  );

  /**
   * QA manual real (ARCHITECTURE.md 7.7/7.8, corregido tras auditoría: la
   * versión anterior de este endpoint volvía a correr `runEventConfigPreview`
   * — el mismo Chromium headless del servidor que ya se había bloqueado —
   * disfrazado de "revisión humana". Un bloqueo externo (CAPTCHA, detección
   * de bot) casi con certeza vuelve a bloquear una segunda corrida
   * automatizada idéntica, así que ese botón nunca daba una verificación
   * humana real. Ahora el link de QA manual (`buildManualQaLink`, frontend
   * `lib/manual-qa-link.ts`) lo arma y lo abre el propio navegador del
   * humano — el SDK ya instalado en el sitio (`sdk/tracking-sdk.js`) detecta
   * el parámetro `tracker_qa` y muestra su propio panel mirando el dataLayer
   * en tiempo real, sin ningún llamado al backend. Esta ruta solo deja
   * constancia de que alguien abrió ese link — nunca un resultado
   * automatizado, `manualPreviewResult` queda en `null` a propósito.
   */
  app.post<{ Params: { propertyAlias: string; id: string } }>(
    '/api/properties/:propertyAlias/pending-items/:id/manual-preview-opened',
    async (request) => {
      const { propertyAlias, id } = request.params;
      const session = await authorize(request, propertyAlias, 'viewer');

      const item = await getPendingItem(id);
      if (item.propertyAlias !== propertyAlias) {
        throw new AppError('VALIDATION_ERROR', `"${id}" no pertenece a la propiedad "${propertyAlias}".`);
      }

      await recordManualPreviewResult(id, null, session.email);
      return { recorded: true };
    }
  );

  /**
   * Aprobación manual (ARCHITECTURE.md 7.9) — la única salida real para un
   * item que quedó en `manual_required` cuando el bloqueo de Playwright es
   * persistente (ej. un CAPTCHA permanente en ese sitio): sin esto, "Ejecutar"
   * vuelve a correr Playwright, que se vuelve a bloquear, indefinidamente —
   * ni el preview manual en verde ni el juicio de un humano tenían forma de
   * traducirse en `qaStatus: 'approved'`, así que el tag quedaba pausado para
   * siempre al publicar (ver `approval/publish-split.ts`, `syncPauseState`).
   *
   * `approver`+ (mismo rol que exige `POST /reject`) — es una anulación
   * explícita de una señal mecánica, no una lectura. Exige una nota (a
   * diferencia del rechazo, donde es opcional) y solo se admite si el item
   * está EXACTAMENTE en `manual_required` — nunca un atajo genérico para
   * saltear QA sobre `pending`/`in_review`, que sí tienen un camino
   * automático real.
   */
  app.post<{ Params: { propertyAlias: string; id: string }; Body: unknown }>(
    '/api/properties/:propertyAlias/pending-items/:id/approve-manually',
    async (request) => {
      const { propertyAlias, id } = request.params;
      const session = await authorize(request, propertyAlias, 'approver');
      const { note } = approveManuallyBodySchema.parse(request.body);

      const item = await getPendingItem(id);
      if (item.propertyAlias !== propertyAlias) {
        throw new AppError('VALIDATION_ERROR', `"${id}" no pertenece a la propiedad "${propertyAlias}".`);
      }
      // Chequeo previo solo para un mensaje de error específico — la
      // condición real que decide si se aprueba vive DENTRO del UPDATE
      // (approveManually, gtm/pending-items.ts), atómica contra una carrera
      // con otra aprobación concurrente sobre el mismo item.
      if (item.qaStatus !== 'manual_required') {
        throw new AppError('VALIDATION_ERROR', 'Este tag ya no está en revisión manual, así que no se puede aprobar aquí.');
      }

      const approved = await approveManually(id, note, session.email);
      if (!approved) {
        throw new AppError('VALIDATION_ERROR', 'Alguien más ya resolvió este tag. Actualiza la página para ver el estado actual.');
      }
      return { approved: true };
    }
  );
}
