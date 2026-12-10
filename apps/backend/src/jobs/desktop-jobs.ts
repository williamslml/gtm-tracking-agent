/** Tareas de escritorio: las mismas que Inngest ejecuta en la web. */
import path from 'node:path';
import { cleanupExpiredOrganizationDeletions } from '../auth/organization-deletion.js';
import { runGa4Tick } from '../ga4/tick.js';
import { cleanupExpiredDisconnectedProperties } from '../gtm/property-cleanup.js';
import { MAX_RETRIES_PER_ITEM } from '../qa/failure-classifier.js';
import { runQaAttempt, type QaItemRequestedEventData, type Step } from '../qa/qa-job.js';
import { cleanupExpiredPublishHistoryDeletions } from '../rollback/publish-history-deletion.js';
import { createLocalScheduler } from './local-scheduler.js';
import { runDueValidations } from '../catalog/validation/service.js';

// Sin Inngest no hay memorización de pasos: cada paso se ejecuta directamente.
const directStep: Step = { run: (_id, fn) => fn() };

let scheduler: ReturnType<typeof createLocalScheduler<QaItemRequestedEventData>> | null = null;

export function desktopJobs() {
  scheduler ??= createLocalScheduler<QaItemRequestedEventData>({
    stateFile: path.join(process.env.GTM_AGENT_DATA_DIR || path.join(process.cwd(), 'data'), 'jobs', 'queue.json'),
    maxAttempts: MAX_RETRIES_PER_ITEM,
    retryDelayMs: 30_000,
    runQa: (data, attempt) => runQaAttempt(data, attempt, directStep),
    runHourly: () => runGa4Tick(directStep),
    // Validación en vivo del Catálogo, solo mientras la app está abierta.
    runValidations: () => runDueValidations(),
    // La limpieza de cuentas sin confirmar es del alta web y aquí no aplica.
    runDaily: async () => {
      await cleanupExpiredDisconnectedProperties();
      await cleanupExpiredOrganizationDeletions();
      await cleanupExpiredPublishHistoryDeletions();
    },
  });
  return scheduler;
}
