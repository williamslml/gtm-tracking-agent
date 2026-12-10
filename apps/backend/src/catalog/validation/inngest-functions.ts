/**
 * Validación en vivo programada en la web (en escritorio la corre el
 * programador local, `jobs/desktop-jobs.ts`). Cada 15 minutos encola solo lo
 * vencido según la frecuencia de cada evento (`schedule.ts`); la validación
 * corre en el mismo proceso, de a una, compartiendo el navegador con el QA.
 */
import { inngest } from '../../lib/inngest-client.js';
import { runDueValidations } from './service.js';

export const runCatalogValidations = inngest.createFunction(
  { id: 'run-catalog-validations' },
  { cron: '*/15 * * * *' },
  async ({ step }: { step: { run: <T>(id: string, fn: () => Promise<T>) => Promise<T> } }) =>
    step.run('queue-due-catalog-validations', () => runDueValidations())
);
