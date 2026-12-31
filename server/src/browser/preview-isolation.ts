/**
 * El sitio puede tener publicado el mismo evento, y su envío al dataLayer aprobaría una configuración que no
 * dispara. La prueba previa registra la suya con un id y un nombre propios, que solo ella puede producir, y los
 * quita de todo lo que devuelve.
 */
import { randomBytes } from 'node:crypto';
import { matchesDataLayerEntry, toSnakeCase } from './datalayer.js';
import type { DataLayerEvent, NetworkCall } from './types.js';

export interface PreviewIsolation {
  /** La configuración que se registra en la página. */
  eventConfig: Record<string, unknown>;
  expectedEvent: string;
  /** Verdadero si la decisión del SDK es de la configuración probada. */
  owns(traceId: string): boolean;
  /** Verdadero si la entrada tiene el nombre que se prueba pero la envió el sitio. */
  isFromSite(entry: DataLayerEvent): boolean;
  dataLayer(entries: DataLayerEvent[]): DataLayerEvent[];
  network(calls: NetworkCall[]): NetworkCall[];
  restore<T>(value: T): T;
}

export function isolatePreview(original: Record<string, unknown>, expectedEvent: string): PreviewIsolation {
  const token = `qp${randomBytes(4).toString('hex')}`;
  const mark = (text: unknown) => `${String(text)}_${token}`;
  // Un nombre sin letras ni números deja la marca sin el guion bajo.
  const marked = new RegExp(`_?${token}`, 'g');
  const restore = <T>(value: T): T =>
    value === undefined ? value : (JSON.parse(JSON.stringify(value).replace(marked, '')) as T);

  const id = String(original.id);
  const markOwnReset = <T>(block: T): T => {
    const cleanup = (block as { cleanup?: { reset?: unknown } } | undefined)?.cleanup;
    if (!Array.isArray(cleanup?.reset)) return block;
    return { ...block, cleanup: { ...cleanup, reset: cleanup.reset.map((item) => (item === id ? mark(id) : item)) } };
  };

  const eventConfig: Record<string, unknown> = { ...markOwnReset(original), id: mark(id), name: mark(original.name) };
  if (Array.isArray(original.steps)) eventConfig.steps = original.steps.map(markOwnReset);
  const otherwise = original.otherwise as { name?: unknown } | undefined;
  if (otherwise)
    eventConfig.otherwise = { ...markOwnReset(otherwise), ...(otherwise.name ? { name: mark(otherwise.name) } : {}) };

  const names = [original.name, otherwise?.name].filter(
    (name): name is string => typeof name === 'string' && name !== ''
  );
  const type = original.eventType === 'ecommerce' ? 'ecommerce.track' : 'custom.track';
  const isFromSite = (entry: DataLayerEvent) =>
    names.some(
      (name, index) => entry.event === (index === 0 ? type : 'custom.track') && entry.event_name === toSnakeCase(name)
    ) ||
    (names.length === 0 && matchesDataLayerEntry(entry, expectedEvent));

  return {
    eventConfig,
    expectedEvent: mark(expectedEvent),
    owns: (traceId) => traceId.includes(token),
    isFromSite,
    dataLayer: (entries) => restore(entries.filter((entry) => !isFromSite(entry))),
    network: restore,
    restore,
  };
}
