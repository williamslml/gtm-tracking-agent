/**
 * El registro de la página trae también lo interno de Tag Manager (carga, clics
 * detectados) y claves técnicas. En la evidencia solo interesa lo que envió el
 * evento.
 */
const INTERNAL_EVENT = /^(gtm|tracker)\./;
const INTERNAL_KEY = /^(event$|eventTimeout$|gtm\.)/;

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

export function capturedEventData(pushes: ReadonlyArray<Record<string, unknown>>): Array<Array<[string, unknown]>> {
  return pushes.flatMap((push) => {
    if (typeof push.event === 'string' && INTERNAL_EVENT.test(push.event)) return [];
    const data = isObject(push.event_data) ? push.event_data : null;
    const entries: Array<[string, unknown]> = data
      ? [...(push.event_name ? [['event_name', push.event_name] as [string, unknown]] : []), ...Object.entries(data)]
      : Object.entries(push).filter(([key, value]) => !INTERNAL_KEY.test(key) && value !== null && value !== undefined);
    return entries.length ? [entries] : [];
  });
}
