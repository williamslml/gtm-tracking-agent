/**
 * Un intento de QA de un item, independiente de quién lo programe: Inngest en la
 * web y la cola local en escritorio. Lanza un error para pedir otro intento.
 */
import { runQaCycleForItem } from './run-qa-cycle.js';
import { notifyIfWorkspaceQaComplete } from './approval-ready-detector.js';
import { withBrowserLock } from '../browser/browser-lock.js';

export type Step = { run: <T>(id: string, fn: () => Promise<T>) => Promise<T> };

export interface QaItemRequestedEventData {
  propertyAlias: string;
  pendingItemId: string;
  containerVersionId: string;
  /** Presente solo si este item es la mitad de un event_contracts CONFIRMADO — ver src/qa/routes.ts y ARCHITECTURE.md 12.3/12.5. */
  pairedItem?: {
    propertyAlias: string;
    pendingItemId: string;
    containerVersionId: string;
  };
}

/** `attempt` es el índice del intento, empezando en 0. */
export async function runQaAttempt(data: QaItemRequestedEventData, attempt: number, step: Step) {
  // El id del step incluye el INTENTO: Inngest memoiza los steps exitosos, así
  // que con un id fijo el reintento devolvía el outcome cacheado, `attempt`
  // volvía a valer 1 y el ciclo de Playwright **nunca se re-ejecutaba**: los
  // reintentos eran decorativos y el item quedaba `pending` para siempre
  // (auditoría 2026-09-19). Con el id por intento, cada reintento corre el QA.
  // Comparte el navegador con la validación en vivo del Catálogo: uno a la
  // vez, con prioridad para el QA (ver browser/browser-lock.ts).
  const outcome = await step.run(`run-qa-cycle-attempt-${attempt + 1}`, () =>
    withBrowserLock('qa', () =>
      runQaCycleForItem({
        propertyAlias: data.propertyAlias,
        pendingItemId: data.pendingItemId,
        containerVersionId: data.containerVersionId,
        attempt: attempt + 1, // Inngest expone `attempt` 0-based; el clasificador lo espera 1-based
        pairedItem: data.pairedItem,
      })
    )
  );

  // Con QA cruzado (`data.pairedItem`, ver run-qa-cycle.ts), el item
  // pareja YA escribió su propio resultado en esta misma invocación —
  // puede ser justo lo último que faltaba de SU workspace, incluso si el
  // primario de acá abajo todavía va a reintentar (son items
  // independientes, cada uno con su propio estado). Por eso este chequeo
  // va ANTES del `throw` de retry, no después, y siempre revisa los dos
  // lados — `notifyIfWorkspaceQaComplete` ya es un no-op seguro si ese
  // workspace todavía tiene algo en 'pending' (ver approval-ready-detector.ts).
  // El id incluye el intento: Inngest memoiza los steps por id y, si el
  // primer intento terminó con retry mientras el workspace aún estaba
  // incompleto, un id fijo impediría reevaluar el cierre real en el intento
  // siguiente.
  await step.run(`notify-if-workspace-qa-complete-attempt-${attempt + 1}`, async () => {
    await notifyIfWorkspaceQaComplete(data.pendingItemId);
    if (data.pairedItem) {
      await notifyIfWorkspaceQaComplete(data.pairedItem.pendingItemId);
    }
  });

  if (outcome.classification.action === 'retry') {
    // No es un error real del step, pero es la única forma de pedirle a
    // Inngest que reintente el step completo (memoización incluida).
    throw new Error(outcome.classification.reason);
  }

  // 'approved' o 'in_review' son estados terminales — no reintentar.
  return outcome;
}
