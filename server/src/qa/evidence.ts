/** Arma la evidencia de una prueba: qué salió, hacia dónde y con qué resultado, sin datos personales. */
import type { QaEvidenceResult } from '../browser/qa-evidence.js';
import { matchesDataLayerEntry } from '../browser/datalayer.js';
import { fixedPersonalData } from '../gtm/personal-data.js';
import type { QASpec } from '../gtm/types.js';
import { cleanForReport, redactDeep } from '../lib/redact.js';
import { checkPlatformExpectations, sameEvent } from '../tracking/expectations.js';
import type { TrackingHit } from '../tracking/types.js';
import type { TestEvidence } from './evidence-types.js';

const MAX_PARAMETERS = 60;
const MAX_VALUE = 300;

type Value = TestEvidence['parameters'][string];

function leaves(value: unknown, key: string): Array<[string, Value]> {
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value).flatMap(([name, item]) => leaves(item, key ? `${key}.${name}` : name));
  }
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? [[key, value]] : [];
}

/** Cada dato se juzga por el nombre de su campo y por la forma de su valor. */
function hidden(key: string, value: Value): Value {
  const field = key.slice(key.lastIndexOf('.') + 1);
  if (fixedPersonalData({ parameter: [{ key: field, value: String(value) }] }).length > 0) return '[oculto]';
  const clean = redactDeep(value, field) as Value;
  return typeof clean === 'string' ? cleanForReport(clean).slice(0, MAX_VALUE) : clean;
}

const clean = (values: Record<string, unknown>): TestEvidence['parameters'] =>
  Object.fromEntries(
    leaves(values, '')
      .slice(0, MAX_PARAMETERS)
      .map(([key, value]) => [key, hidden(key, value)])
  );

/** La entrada de la capa de datos del evento, sin lo que agrega GTM ni su nombre. */
function dataLayerValues(result: QaEvidenceResult, spec: QASpec): Record<string, unknown> | null {
  if (!result.expectedEvent) return null;
  const entry = [...result.observedDataLayer].reverse().find((item) => matchesDataLayerEntry(item, result.expectedEvent, spec.eventConfig));
  if (!entry) return null;
  const values = Object.fromEntries(Object.entries(entry).filter(([key]) => !['event', 'event_name', 'event_data'].includes(key) && !key.startsWith('gtm.')));
  const data = entry.event_data;
  return typeof data === 'object' && data !== null ? { ...data, ...values } : values;
}

/** Un envío por plataforma: el que cumple lo esperado y, si ninguno cumple, lo que sí salió. */
function sentHits(result: QaEvidenceResult, spec: QASpec): TrackingHit[] {
  const hits = result.tracking?.hits ?? [];
  const expected = (spec.platformExpectations ?? []).map((expectation) => {
    const own = hits.filter((hit) => hit.platform === expectation.platform);
    return own.find((hit) => checkPlatformExpectations([hit], [expectation]).length === 0) ?? own[0];
  });
  const fragments = [...(spec.networkMatch ?? []), ...(spec.networkMatchAll ?? [])];
  const found = spec.platformExpectations?.length
    ? expected
    : hits.filter((hit) => sameEvent(hit.platform, hit.event, result.expectedEvent) || fragments.some((fragment) => hit.request.url.includes(fragment)));
  const byPlatform = new Map<string, TrackingHit>();
  for (const hit of found) if (hit && !byPlatform.has(hit.platform)) byPlatform.set(hit.platform, hit);
  return [...byPlatform.values()];
}

export function buildEvidence(result: QaEvidenceResult, spec: QASpec, status: TestEvidence['status'], fingerprint: string): TestEvidence[] {
  const context = result.context ?? {
    route: URL.canParse(spec.baseUrl) ? new URL(spec.baseUrl).pathname : '/',
    viewport: spec.viewport ?? 'desktop',
    response: spec.simulate?.length ? ('simulated' as const) : ('none' as const),
  };
  const passed = status === 'passed';
  const base = {
    route: cleanForReport(context.route),
    viewport: context.viewport,
    at: new Date().toISOString(),
    response: context.response,
    status,
    fingerprint,
    ...(passed && result.context?.screenshot ? { screenshot: result.context.screenshot } : {}),
  };
  const event = result.expectedEvent || spec.platformExpectations?.[0]?.event || '';
  // Bloqueada o sin correr: no se vio nada que contar como enviado.
  const ran = passed || status === 'failed';
  const hits = ran ? sentHits(result, spec) : [];
  if (hits.length > 0) {
    return hits.map((hit) => ({ ...base, event: event || hit.event || '', platform: hit.platform, parameters: clean(hit.params) }));
  }
  const values = ran ? dataLayerValues(result, spec) : null;
  const platforms = values ? ['dataLayer'] : [...new Set((spec.platformExpectations ?? []).map((item) => item.platform))];
  return (platforms.length > 0 ? platforms : ['dataLayer']).map((platform) => ({ ...base, event, platform, parameters: clean(values ?? {}) }));
}
