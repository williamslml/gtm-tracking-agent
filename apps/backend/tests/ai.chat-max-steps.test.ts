/**
 * Tope de pasos por turno: se configura por env (`CHAT_MAX_STEPS`) y tiene que
 * ser robusto ante configuraciones malas, porque cada paso es un request pago al
 * proveedor de IA. Se prueban los tres bordes: default, inválido y por encima del
 * techo.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

async function cargarConValor(valor: string | undefined): Promise<{ tope: number; limite: number }> {
  vi.resetModules();
  if (valor === undefined) vi.unstubAllEnvs();
  else vi.stubEnv('CHAT_MAX_STEPS', valor);
  const modulo = await import('../src/ai/chat.js');
  return { tope: modulo.CHAT_MAX_STEPS, limite: modulo.CHAT_MAX_STEPS_LIMIT };
}

describe('CHAT_MAX_STEPS (config por env robusta)', () => {
  beforeEach(() => {
    vi.resetModules();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('sin env usa el default histórico (8)', async () => {
    const { tope } = await cargarConValor(undefined);
    expect(tope).toBe(8);
  });

  it('con un valor válido lo respeta (6, la bajada que habilita la telemetría)', async () => {
    const { tope } = await cargarConValor('6');
    expect(tope).toBe(6);
  });

  it('con valores inválidos cae al default y no rompe el turno', async () => {
    for (const malo of ['abc', '0', '-3', '2.5', '']) {
      const { tope } = await cargarConValor(malo);
      expect(tope, `con "${malo}"`).toBe(8);
    }
  });

  it('por encima del techo se acota al máximo permitido (no se acepta 999)', async () => {
    const { tope, limite } = await cargarConValor('999');
    expect(tope).toBe(limite);
    expect(limite).toBeLessThan(999);
  });
});
