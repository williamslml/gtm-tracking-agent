/**
 * Smoke test: el módulo se importa sin lanzar (el cliente de Inngest se
 * construye sin llamar a la red) y la función queda definida con el id
 * esperado. La lógica de negocio real está en runQaCycleForItem
 * (tests/run-qa-cycle.test.ts) — el runtime de step functions de Inngest
 * en sí se verifica manualmente con `npx inngest-cli dev` (ver TESTING.md),
 * no con Vitest.
 */
import { describe, expect, it } from 'vitest';
import { cleanupDisconnectedProperties, inngest, runQaForPendingItem } from '../src/qa/inngest-functions.js';

describe('inngest-functions', () => {
  it('define el cliente y la función de QA por item', () => {
    expect(inngest).toBeDefined();
    expect(runQaForPendingItem).toBeDefined();
    expect(runQaForPendingItem.id()).toBe('run-qa-for-pending-item');
  });

  it('el id de cleanup-disconnected-properties no cambió — Inngest la tiene registrada por ese id, y ahora también le agrega el paso de limpieza de organizaciones', () => {
    expect(cleanupDisconnectedProperties.id()).toBe('cleanup-disconnected-properties');
  });
});
