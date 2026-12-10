/**
 * Step functions de Inngest para el bucle de QA con reintentos por item
 * (ver TECH_STACK.md y ARCHITECTURE.md).
 * Cada pending_item corre como una función independiente — si uno falla y
 * se reintenta, no vuelve a correr el QA de los demás.
 *
 * Glue delgada sobre runQaCycleForItem (src/qa/run-qa-cycle.ts), que es
 * donde vive la lógica testable sin runtime de Inngest. Esta capa solo
 * decide cuándo dejar que Inngest reintente el step (throw) y cuándo
 * terminar sin reintentar (in_review es un estado terminal, no un
 * error — Inngest no debe seguir reintentando aunque queden intentos).
 *
 * Verificación manual recomendada antes de producción (mismo criterio que
 * el bug de stdout de Fase 2, ver LOGGING.md): correr `npx inngest-cli dev`
 * localmente y disparar el evento `qa/item.requested` a mano — el step
 * function real no se ejerce con Vitest, sólo runQaCycleForItem.
 */
import { inngest } from '../lib/inngest-client.js';
import { runQaAttempt, type QaItemRequestedEventData, type Step } from './qa-job.js';
import { MAX_RETRIES_PER_ITEM } from './failure-classifier.js';
import { cleanupExpiredDisconnectedProperties } from '../gtm/property-cleanup.js';
import { deleteExpiredUnverifiedAccounts } from '../auth/unverified-account-cleanup.js';
import { cleanupExpiredOrganizationDeletions } from '../auth/organization-deletion.js';
import { cleanupExpiredPublishHistoryDeletions } from '../rollback/publish-history-deletion.js';

export { inngest };

export type { QaItemRequestedEventData };

export const runQaForPendingItem = inngest.createFunction(
  { id: 'run-qa-for-pending-item', retries: (MAX_RETRIES_PER_ITEM - 1) as 0 | 1 | 2 },
  { event: 'qa/item.requested' },
  async ({ event, step, attempt }: { event: { data: QaItemRequestedEventData }; step: Step; attempt: number }) =>
    runQaAttempt(event.data, attempt, step)
);

/**
 * Retención de propiedades desconectadas (pedido explícito: "si pasa más de
 * 90 días sin reconectar se borra") — corre una vez por día, borra en
 * cascada cualquier propiedad con `disconnectedAt` más viejo que
 * `DISCONNECTED_PROPERTY_RETENTION_DAYS` (src/gtm/property-cleanup.ts).
 * Cron, no evento — nadie dispara esto a propósito, es limpieza de fondo.
 *
 * El segundo paso (organizaciones con eliminación pedida, ver
 * src/auth/organization-deletion.ts) corre DESPUÉS del de propiedades, en la
 * misma función — a propósito, no un cron sibling aparte: ese paso solo
 * borra una organización cuando queda en cero propiedades, y ese estado
 * recién existe una vez que el paso de arriba terminó de correr en el día.
 * Dos crons independientes no garantizarían ese orden.
 */
export const cleanupDisconnectedProperties = inngest.createFunction(
  { id: 'cleanup-disconnected-properties' },
  { cron: '0 3 * * *' },
  async ({ step }: { step: { run: <T>(id: string, fn: () => Promise<T>) => Promise<T> } }) => {
    const properties = await step.run('cleanup-expired-disconnected-properties', () =>
      cleanupExpiredDisconnectedProperties()
    );
    const organizations = await step.run('cleanup-expired-organization-deletions', () =>
      cleanupExpiredOrganizationDeletions()
    );
    return { properties, organizations };
  }
);

/**
 * Borrado de cuentas sin confirmar el correo (pedido explícito: "si no
 * confirma en 7 días se borra la cuenta") — corre una vez por día, borra en
 * cascada cualquier `user` con `emailVerified: false` más viejo que
 * `UNVERIFIED_ACCOUNT_RETENTION_DAYS` (src/auth/unverified-account-cleanup.ts).
 * Horario distinto al de arriba a propósito, para no competir por el mismo
 * minuto de cron con la limpieza de propiedades.
 */
export const cleanupUnverifiedAccounts = inngest.createFunction(
  { id: 'cleanup-unverified-accounts' },
  { cron: '0 4 * * *' },
  async ({ step }: { step: { run: <T>(id: string, fn: () => Promise<T>) => Promise<T> } }) => {
    return step.run('delete-expired-unverified-accounts', () => deleteExpiredUnverifiedAccounts());
  }
);

/**
 * Purga definitiva de versiones del Historial con borrado pedido hace más
 * de 30 días y nunca cancelado (src/rollback/publish-history-deletion.ts).
 * Función independiente de `cleanupDisconnectedProperties` — dominio sin
 * ninguna dependencia de orden con propiedades/organizaciones.
 */
export const cleanupPublishHistoryDeletions = inngest.createFunction(
  { id: 'cleanup-publish-history-deletions' },
  { cron: '0 3 * * *' },
  async ({ step }: { step: { run: <T>(id: string, fn: () => Promise<T>) => Promise<T> } }) => {
    return step.run('cleanup-expired-publish-history-deletions', () => cleanupExpiredPublishHistoryDeletions());
  }
);
