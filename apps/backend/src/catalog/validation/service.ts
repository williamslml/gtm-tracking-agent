/**
 * Orquestación de la validación en vivo del Catálogo: pedidos manuales
 * («Volver a validar»), la vuelta programada (programador local en
 * escritorio, Inngest en la web) y la validación inmediata cuando el
 * Monitoreo de GA4 detecta una caída entre dos validaciones.
 */
import type { EventHealthResult } from '../../ga4/evaluator.js';
import { childLogger } from '../../lib/logger.js';
import type { EmailGateway } from '../../notifications/email-gateway.js';
import { getEmailGateway } from '../../notifications/resend-gateway.js';
import { runLiveValidation, type LiveCheckRunner } from './live-check.js';
import { notifyValidationFailure, shouldNotifyFailure } from './notify.js';
import { createValidationQueue } from './queue.js';
import { effectiveFrequencyHours, selectDueEvents } from './schedule.js';
import { isCorrectionOpen, needsPostCorrectionValidation } from './status.js';
import { isCorrectionPublished } from '../config-fingerprint.js';
import {
  clearCorrection,
  clearStaleQueuedMarks,
  getCatalogEvent,
  getState,
  listAllActiveCatalogEvents,
  listPropertyFrequencies,
  listStates,
  markQueued,
  recordGa4Statuses,
  recordResult,
  type CatalogEventRow,
  type ValidationTrigger,
} from './store.js';

const log = childLogger('catalog.validation');

interface ValidationJob {
  catalogEventId: string;
  trigger: ValidationTrigger;
  requestedBy: string | null;
}

let liveCheckRunner: LiveCheckRunner | undefined;
let emailGateway: EmailGateway | undefined;

/** Solo para tests: navegador y correo simulados. */
export function setValidationDependenciesForTests(deps: { runner?: LiveCheckRunner; gateway?: EmailGateway }): void {
  liveCheckRunner = deps.runner;
  emailGateway = deps.gateway;
}

async function processJob(job: ValidationJob): Promise<void> {
  const event = await getCatalogEvent(job.catalogEventId);
  if (!event || event.status !== 'active') {
    log.info({ catalogEventId: job.catalogEventId }, 'el evento ya no está publicado: se omite su validación');
    return;
  }
  const startedAt = new Date();
  const check = await runLiveValidation(event, liveCheckRunner);
  const finishedAt = new Date();
  const before = await getState(event.id);
  const { current } = await recordResult({
    catalogEventId: event.id,
    propertyAlias: event.propertyAlias,
    trigger: job.trigger,
    requestedBy: job.requestedBy,
    startedAt,
    finishedAt,
    outcome: check.outcome,
    reason: check.reason,
    checkedVia: check.checkedVia,
    evidence: check.evidence,
    possibleFalseAlarm: check.outcome === 'passed' && Boolean(before?.ga4DropDetectedAt),
  });

  // La corrección ya se publicó (cambió la etiqueta o el activador de ESTE
  // evento) y ahora se validó en el sitio: queda cerrada.
  let correctionStartedAt = current.correctionStartedAt;
  const correctionPublished = isCorrectionPublished(event, current.correctionBaseline);
  if (correctionStartedAt && check.outcome !== 'unavailable' && correctionPublished) {
    await clearCorrection(event.id);
    correctionStartedAt = null;
  }

  if (check.outcome === 'failed') {
    const correctionOpen = isCorrectionOpen({
      publishedAt: event.publishedAt,
      correctionStartedAt,
      correctionPublished,
      lastValidatedAt: current.lastValidatedAt,
      now: finishedAt,
    });
    if (shouldNotifyFailure(current, correctionOpen)) {
      await notifyValidationFailure(event, check.reason, finishedAt, emailGateway ?? getEmailGateway());
    }
  }
  log.info(
    { catalogEventId: event.id, propertyAlias: event.propertyAlias, outcome: check.outcome, trigger: job.trigger },
    'validación en vivo terminada'
  );
}

const queue = createValidationQueue<ValidationJob>({
  run: processJob,
  delayMs: () => Number(process.env.CATALOG_VALIDATION_DELAY_MS ?? 3000),
});

/** Encola la validación de esos eventos (los que ya estén en la cola no se repiten). */
export async function requestValidations(
  events: readonly CatalogEventRow[],
  trigger: ValidationTrigger,
  requestedBy: string | null
): Promise<{ queued: number; alreadyQueued: number }> {
  const fresh = events.filter((event, index) => !queue.isQueued(event.id) && events.findIndex((other) => other.id === event.id) === index);
  // La marca va antes de encolar: si la validación termina enseguida, no
  // puede quedar marcada como «en cola» después de terminar.
  await markQueued(
    fresh.map((event) => ({ catalogEventId: event.id, propertyAlias: event.propertyAlias })),
    new Date()
  );
  const added = queue.enqueue(fresh.map((event) => ({ catalogEventId: event.id, trigger, requestedBy })));
  return { queued: added.length, alreadyQueued: events.length - added.length };
}

/**
 * Vuelta programada: encola cada evento vencido UNA sola vez, aunque la app
 * haya estado cerrada varios períodos (ver `schedule.ts`). Las correcciones
 * ya publicadas que todavía no se validaron van primero.
 */
export async function runDueValidations(now: Date = new Date()): Promise<{ queued: number }> {
  const events = await listAllActiveCatalogEvents();
  if (events.length === 0) return { queued: 0 };
  const [frequencies, states] = await Promise.all([
    listPropertyFrequencies([...new Set(events.map((event) => event.propertyAlias))]),
    listStates(events.map((event) => event.id)),
  ]);
  const schedulable = events.map((event) => {
    const state = states.get(event.id);
    return {
      event,
      catalogEventId: event.id,
      lastAttemptAt: state?.lastAttemptAt ?? null,
      frequencyHours: effectiveFrequencyHours(state?.frequencyHours, frequencies.get(event.propertyAlias)),
      afterCorrection: needsPostCorrectionValidation({
        publishedAt: event.publishedAt,
        correctionStartedAt: state?.correctionStartedAt ?? null,
        correctionPublished: isCorrectionPublished(event, state?.correctionBaseline ?? null),
        lastAttemptAt: state?.lastAttemptAt ?? null,
        now,
      }),
    };
  });
  const afterCorrection = schedulable.filter((entry) => entry.afterCorrection);
  const due = selectDueEvents(
    schedulable.filter((entry) => !entry.afterCorrection),
    now
  );
  const { queued } = await requestValidations(
    [...afterCorrection, ...due].map((entry) => entry.event),
    'scheduled',
    null
  );
  if (queued > 0) log.info({ queued }, 'validaciones programadas en cola');
  return { queued };
}

/**
 * Lo llama la vuelta del Monitoreo de GA4 (`ga4/tick.ts`) después de evaluar
 * una propiedad: guarda el estado de cada evento y, si alguno empezó a caer,
 * lo valida enseguida en el sitio. Nunca hace fallar la vuelta de GA4.
 */
export async function onGa4HealthEvaluated(propertyAlias: string, results: readonly EventHealthResult[], now: Date): Promise<void> {
  try {
    const statuses = new Map(results.map((result) => [result.eventName, result.status]));
    const newDrops = await recordGa4Statuses(propertyAlias, statuses, now);
    if (newDrops.length > 0) {
      await requestValidations(newDrops, 'ga4_drop', null);
      log.info({ propertyAlias, count: newDrops.length }, 'caída en GA4: se validan los eventos en el sitio');
    }
  } catch (error) {
    log.error({ err: error, propertyAlias }, 'no se pudo registrar el estado de GA4 para la validación en vivo');
  }
}

/** Al arrancar: la cola en memoria está vacía, así que ningún evento puede seguir marcado «en cola». */
export async function resetQueuedMarks(): Promise<void> {
  await clearStaleQueuedMarks(queue.queuedIds());
}

/** Solo para tests. */
export function validationQueueIdle(): Promise<void> {
  return queue.idle();
}
