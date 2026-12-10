import '@testing-library/jest-dom/vitest';

// jsdom no implementa estos métodos del Pointer Events API — Radix UI
// (Select/Dialog/etc.) los llama al abrir/cerrar, y sin este stub cualquier
// test que interactúe con un <Select> real (no solo mockeado) revienta con
// "target.hasPointerCapture is not a function". No es un bug de este
// proyecto, es la incompatibilidad conocida jsdom↔Radix — ver
// https://github.com/radix-ui/primitives/issues/1822.
if (!Element.prototype.hasPointerCapture) {
  Element.prototype.hasPointerCapture = () => false;
}
if (!Element.prototype.setPointerCapture) {
  Element.prototype.setPointerCapture = () => {};
}
if (!Element.prototype.releasePointerCapture) {
  Element.prototype.releasePointerCapture = () => {};
}
if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}

// jsdom tampoco implementa ResizeObserver — @radix-ui/react-use-size (usado
// por Checkbox, entre otros) lo llama al montar, y sin este stub cualquier
// test que renderice un Checkbox real revienta con "ResizeObserver is not
// defined". Misma naturaleza que los stubs de arriba: incompatibilidad
// jsdom↔Radix, no un bug de este proyecto.
if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

// jsdom no expone un localStorage funcional (el getter existe pero solo
// responde al flag `--localstorage-file` del CLI, no tiene getItem/setItem) —
// el modo demo persiste la política de ubicación ahí (ver demo-data.ts), así
// que sus tests necesitan un Storage real en memoria. Misma naturaleza que
// los stubs de arriba: incompatibilidad del entorno de test, no un bug del
// proyecto.
if (typeof window !== 'undefined' && !window.localStorage?.getItem) {
  const store = new Map<string, string>();
  const memoryStorage: Storage = {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    removeItem: (key: string) => void store.delete(key),
    setItem: (key: string, value: string) => void store.set(key, String(value)),
  };
  Object.defineProperty(window, 'localStorage', { value: memoryStorage, configurable: true });
}
