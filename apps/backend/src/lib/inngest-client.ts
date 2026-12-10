/**
 * Instancia única de `Inngest` para todo el backend — un solo cliente
 * (`id: 'gtm-qa'`), nunca uno por módulo de dominio. Vive en su propio
 * archivo (y no en `qa/inngest-functions.ts`, donde vivía antes) porque
 * `tests/server.test.ts` mockea `qa/inngest-functions.js` para reemplazar
 * `inngest` por un stub que solo implementa `.send()` (así los tests no
 * encolan eventos reales de QA) — cualquier OTRO módulo que también
 * necesite `inngest.createFunction()` (ej. `ga4/inngest-functions.ts`) tiene
 * que importar el cliente real desde acá, nunca re-exportado a través de
 * `qa/inngest-functions.js`, o hereda ese mock y `createFunction` deja de
 * existir (bug real encontrado al conectar la Fase 2 del Monitoreo GA4).
 */
import { Inngest } from 'inngest';

export const inngest = new Inngest({ id: 'gtm-qa' });
