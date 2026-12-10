/**
 * Compuerta de versiones entre la aplicación y el Worker de un espacio, con la versión
 * real que trae este repositorio: el Worker N, N-1 (funciona, conviene actualizar), N-2
 * (bloquea hasta actualizar) y uno más nuevo que la aplicación.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-explicit-any -- módulos CommonJS sin tipos. */
const load = createRequire(import.meta.url);
const { COMPATIBILITY_WINDOW, UPDATABLE, BLOCKING, compareVersions, readBundledRelease }: any = load('../../desktop/src/space-version.cjs');

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..', '..');
const bundled = readBundledRelease(repoRoot);
const N: number = bundled.workerVersion;

const stateOf = (workerVersion: number | null, extra: Record<string, unknown> = {}) =>
  compareVersions({ bundled, remote: { workerVersion, schemaVersion: bundled.schemaVersion, appliedSchemaVersion: bundled.schemaVersion, ...extra } });

describe(`Worker N = ${N} frente a la aplicación`, () => {
  it('el Worker de la misma versión está al día', () => {
    expect(stateOf(N)).toBe('current');
  });

  it('el Worker N-1 funciona y conviene actualizarlo', () => {
    expect(N).toBeGreaterThanOrEqual(2);
    const state = stateOf(N - 1);
    expect(state).toBe('update_available');
    expect(UPDATABLE.has(state)).toBe(true);
    expect(BLOCKING.has(state)).toBe(false);
  });

  it('el Worker N-2 bloquea hasta actualizar', () => {
    expect(N).toBeGreaterThanOrEqual(3);
    const state = stateOf(N - 2);
    expect(state).toBe('update_required');
    expect(UPDATABLE.has(state)).toBe(true);
    expect(BLOCKING.has(state)).toBe(true);
  });

  it('un Worker sin la ruta de versión cuenta como versión 1', () => {
    expect(compareVersions({ bundled, remote: { workerVersion: null } })).toBe(N - 1 > COMPATIBILITY_WINDOW ? 'update_required' : 'update_available');
  });

  it('un Worker más nuevo que la aplicación funciona dentro de la ventana y bloquea fuera de ella', () => {
    const near = stateOf(N + COMPATIBILITY_WINDOW);
    expect(near).toBe('app_update_available');
    expect(BLOCKING.has(near)).toBe(false);
    expect(UPDATABLE.has(near)).toBe(false);
    const far = stateOf(N + COMPATIBILITY_WINDOW + 1);
    expect(far).toBe('app_update_required');
    expect(BLOCKING.has(far)).toBe(true);
    // Ninguna app actualiza un Worker más nuevo que ella.
    expect(UPDATABLE.has(far)).toBe(false);
  });

  it('con la misma versión pero migraciones sin aplicar, también exige actualizar', () => {
    expect(stateOf(N, { appliedSchemaVersion: bundled.schemaVersion - 1 })).toBe('update_required');
    expect(stateOf(N, { appliedSchemaVersion: null })).toBe('current');
  });

  it('la ventana de compatibilidad coincide con la que anuncia el Worker', () => {
    // `compatibleFrom` de `GET /v1/version` es `max(1, N - 1)`: la ventana es de una versión.
    expect(COMPATIBILITY_WINDOW).toBe(1);
    expect(stateOf(Math.max(1, N - COMPATIBILITY_WINDOW))).not.toBe('update_required');
  });
});
