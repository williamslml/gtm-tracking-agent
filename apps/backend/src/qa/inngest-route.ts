/**
 * Expone las funciones de Inngest (src/qa/inngest-functions.ts) sobre HTTP
 * para que el runtime de Inngest (Dev Server local, o Inngest Cloud en
 * producción) pueda descubrirlas e invocarlas. Sin este endpoint,
 * `inngest.send()` (src/qa/routes.ts) encola eventos que nadie procesa
 * nunca — el bucle de reintento de QA quedaría inerte en cualquier entorno
 * real.
 *
 * Vive fuera de /api/* a propósito, igual que /exports/:filename (ver
 * src/server.ts): Inngest firma sus propias requests con
 * INNGEST_SIGNING_KEY (o corre sin firma en modo dev), nunca manda la
 * cookie de sesión de Better Auth que exige el gate de /api/*.
 */
import type { FastifyInstance } from 'fastify';
import { serve } from 'inngest/fastify';
import {
  inngest,
  runQaForPendingItem,
  cleanupDisconnectedProperties,
  cleanupUnverifiedAccounts,
  cleanupPublishHistoryDeletions,
} from './inngest-functions.js';
import { runGa4MetricsCollection } from '../ga4/inngest-functions.js';
import { runCatalogValidations } from '../catalog/validation/inngest-functions.js';

export function registerInngestRoute(app: FastifyInstance): void {
  app.route({
    method: ['GET', 'POST', 'PUT'],
    url: '/inngest',
    handler: serve({
      client: inngest,
      functions: [
        runQaForPendingItem,
        cleanupDisconnectedProperties,
        cleanupUnverifiedAccounts,
        cleanupPublishHistoryDeletions,
        runGa4MetricsCollection,
        runCatalogValidations,
      ],
    }),
  });
}
