import { describe, it, expect, vi, beforeEach } from 'vitest';
import { isDemoModeEnabled, setDemoMode, subscribeDemoMode } from './demo-mode';

beforeEach(() => {
  setDemoMode(false);
});

describe('demo-mode store', () => {
  it('arranca desactivado', () => {
    expect(isDemoModeEnabled()).toBe(false);
  });

  it('setDemoMode(true) activa el modo', () => {
    setDemoMode(true);
    expect(isDemoModeEnabled()).toBe(true);
  });

  it('notifica a los suscriptores cuando cambia', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeDemoMode(listener);

    setDemoMode(true);
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    setDemoMode(false);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('no rompe si no hay ventana ni localStorage disponible', () => {
    const originalWindow = globalThis.window;
    vi.stubGlobal('window', undefined as unknown as Window & typeof globalThis);

    expect(() => setDemoMode(true)).not.toThrow();
    expect(isDemoModeEnabled()).toBe(true);

    vi.stubGlobal('window', originalWindow);
  });
});
