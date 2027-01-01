/** Vuelve a probar eventos publicados en el sitio real, a pedido y sin enviar datos a las plataformas. */
import { withCancellableBrowser } from '../../browser/cancellable.js';
import { missingRowsNotes, monitorProperty, type MonitorReport } from '../../ga4/monitor.js';
import { ga4LinkOf } from '../../ga4/report.js';
import { getProperty } from '../../gtm/client.js';
import { AppError } from '../../lib/errors.js';
import { pause, type Operation } from '../../lib/operation.js';
import { propertyState, updatePropertyState, type CatalogValidation } from '../../store/state.js';
import { readPropertyCatalog, type CatalogRow } from '../query.js';
import { buildCorrectionMessage, loadCorrectionSpec, MAX_EVENTS_PER_CORRECTION } from './correction.js';
import { runLiveValidation, urlsOf, type LiveCheckRunner } from './live-check.js';
import { isCorrectionOpen } from './status.js';

/** Pausa entre eventos para no cargar el sitio de la persona. */
const BETWEEN_EVENTS_MS = 2_000;

export interface ValidatedEvent extends CatalogValidation {
  tagId: string;
  eventName: string;
}

function select(rows: CatalogRow[], tagIds: readonly string[] | undefined): CatalogRow[] {
  // Un evento secundario no tiene prueba propia, y su resultado pisaría el del principal del mismo tag.
  const active = rows.filter((row) => row.isLive && !row.secondary);
  if (!tagIds) return active;
  const missing = tagIds.filter((id) => !active.some((row) => row.tagId === id));
  if (missing.length > 0)
    throw new AppError('VALIDATION_ERROR', `No hay eventos publicados con estos tags: ${missing.join(', ')}.`);
  return active.filter((row) => tagIds.includes(row.tagId));
}

export async function validateCatalogEvents(
  propertyAlias: string,
  tagIds: readonly string[] | undefined,
  operation: Operation = {},
  runner?: LiveCheckRunner,
  confirm?: (urls: string[]) => Promise<void>
): Promise<{ results: ValidatedEvent[]; withoutTest: Array<{ tagId: string; eventName: string }> }> {
  const { rows } = await readPropertyCatalog(await getProperty(propertyAlias));
  const selected = select(rows, tagIds);
  const events = selected.filter((row) => row.qaItemId);
  const withoutTest = selected.filter((row) => !row.qaItemId).map(({ tagId, eventName }) => ({ tagId, eventName }));
  await confirm?.((await Promise.all(events.map(urlsOf))).flat());
  const results: ValidatedEvent[] = [];
  for (const [index, row] of events.entries()) {
    operation.signal?.throwIfAborted();
    operation.progress?.(index, events.length, `Probando ${row.eventName}`);
    if (index > 0) await pause(BETWEEN_EVENTS_MS, operation.signal);
    const check = await withCancellableBrowser('validation', operation.signal, () => runLiveValidation(row, runner));
    const validation: CatalogValidation = {
      ...check,
      validatedAt: new Date().toISOString(),
      configFingerprint: row.configFingerprint,
    };
    updatePropertyState(propertyAlias, (state) => {
      state.validations[row.tagId] = validation;
      const correction = state.corrections[row.tagId];
      if (correction && !isCorrectionOpen({ correction, validation, configFingerprint: row.configFingerprint }))
        delete state.corrections[row.tagId];
    });
    results.push({ ...validation, tagId: row.tagId, eventName: row.eventName });
  }
  return { results, withoutTest };
}

function describeGa4(event: CatalogRow, isLinked: boolean, report: MonitorReport | null): string {
  if (!isLinked) return 'Esta propiedad no tiene GA4 vinculado, así que no se sabe si llega.';
  if (!report) return 'No se pudo consultar GA4 ahora.';
  const found = report.events.find((item) => item.eventName === event.eventName);
  if (!found) return report.notInGa4.find((item) => item.eventName === event.eventName)?.reason ?? 'Sin datos.';
  const since = found.since ? ` Con problemas desde el ${found.since}.` : '';
  return `${found.count} en los últimos ${report.period.days} días con datos completos, frente a ${found.previousCount} en los anteriores. Último dato: ${found.lastSeen ?? 'ninguno'}.${since}${missingRowsNotes(
    report
  )
    .map((note) => ` ${note}`)
    .join('')}`;
}

/** Abre la corrección y devuelve lo que se sabe de cada evento para corregirlo. */
export async function startCorrection(propertyAlias: string, tagIds: readonly string[]): Promise<{ context: string }> {
  if (tagIds.length === 0 || tagIds.length > MAX_EVENTS_PER_CORRECTION) {
    throw new AppError('VALIDATION_ERROR', `Elige entre 1 y ${MAX_EVENTS_PER_CORRECTION} eventos para corregir.`);
  }
  const property = await getProperty(propertyAlias);
  const { rows } = await readPropertyCatalog(property);
  const events = select(rows, tagIds);
  const { validations } = propertyState(propertyAlias);
  const link = ga4LinkOf(property);
  // GA4 suma contexto: si no responde, la corrección sigue y lo dice.
  const report = link ? await monitorProperty(link, events).catch(() => null) : null;
  const contexts = await Promise.all(
    events.map(async (event) => ({
      event,
      lastResult: validations[event.tagId] ?? null,
      spec: await loadCorrectionSpec(event),
      ga4: describeGa4(event, link !== null, report),
    }))
  );
  updatePropertyState(propertyAlias, (state) => {
    for (const event of events)
      state.corrections[event.tagId] = {
        startedAt: new Date().toISOString(),
        configFingerprint: event.configFingerprint,
      };
  });
  return { context: buildCorrectionMessage(contexts) };
}
