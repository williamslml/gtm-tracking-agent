/**
 * Anota en la página qué configuraciones se registran en el SDK. Con sus decisiones (`getTrace`) permite saber
 * cuál de ellas envió un evento: el nombre solo no basta, porque otro tag o el sitio pueden usar el mismo.
 */
import type { BrowserContext } from 'playwright';

export const SDK_SNAPSHOT = '__qaSdkSnapshot';

/** Como texto: una función serializada arrastraría ayudas del empaquetado que la página no tiene. */
const WATCH = `(function () {
  if (window.top !== window) return;
  var registered = [];
  var current = window.tracker;
  function watch(engine) {
    if (!engine || !engine._events || engine.__qaWatched || typeof engine.registerEvent !== 'function') return;
    var register = engine.registerEvent;
    engine.__qaWatched = true;
    engine.registerEvent = function (config) {
      try {
        if (config && config.id && registered.length < 500) registered.push(JSON.parse(JSON.stringify(config)));
      } catch (e) {}
      return register.apply(this, arguments);
    };
  }
  Object.defineProperty(window, 'tracker', {
    configurable: true,
    enumerable: true,
    get: function () { return current; },
    set: function (value) {
      current = value;
      try { watch(value); } catch (e) {}
    },
  });
  window.${SDK_SNAPSHOT} = function () {
    var trace = null;
    try {
      if (current && typeof current.getTrace === 'function') {
        trace = current.getTrace().map(function (note) { return { id: String(note.id), reason: String(note.reason) }; });
      }
    } catch (e) {}
    return { trace: trace, registered: registered };
  };
})();`;

export interface SdkSnapshot {
  /** `null`: la página no tiene un SDK que informe sus decisiones. */
  trace: Array<{ id: string; reason: string }> | null;
  registered: Array<Record<string, unknown>>;
}

export async function installSdkWatch(context: BrowserContext): Promise<void> {
  await context.addInitScript({ content: WATCH });
}
