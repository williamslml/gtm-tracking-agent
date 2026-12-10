/**
 * Cron horario del Monitoreo GA4 — Fase 2 (D1-D8). Glue delgada sobre `collector.ts`/`evaluator.ts` (la lógica
 * testable sin runtime de Inngest, mismo criterio que
 * `qa/inngest-functions.ts` sobre `qa/run-qa-cycle.ts`). Reusa el cliente
 * singleton de `lib/inngest-client.ts` (un solo `Inngest({id: 'gtm-qa'})`
 * para todo el backend) — nunca una instancia nueva por módulo, y NUNCA
 * importado a través de `qa/inngest-functions.js` (ver el comentario de
 * `lib/inngest-client.ts`: ese path se mockea en `tests/server.test.ts` con
 * un stub que no implementa `createFunction`).
 */
import { inngest } from '../lib/inngest-client.js';
import { runGa4Tick } from './tick.js';

export const runGa4MetricsCollection = inngest.createFunction(
  { id: 'run-ga4-metrics-collection' },
  { cron: '0 * * * *' },
  async ({ step }: { step: { run: <T>(id: string, fn: () => Promise<T>) => Promise<T> } }) => runGa4Tick(step)
);
