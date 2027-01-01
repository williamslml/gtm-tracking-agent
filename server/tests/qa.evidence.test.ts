/** Evidencia de cada prueba: lo enviado, sin datos personales, y cuándo deja de valer. */
import { describe, expect, it } from 'vitest';
import type { QaEvidenceResult } from '../src/browser/qa-evidence.js';
import { buildEvidence } from '../src/qa/evidence.js';
import {
  currentEvidence,
  getPendingItem,
  registerPendingItem,
  updatePendingItemQaResult,
} from '../src/gtm/pending-items.js';
import type { TrackingHit } from '../src/tracking/types.js';

const spec = { baseUrl: 'https://sitio.test/contacto?x=1', interactions: [], expectedEvent: 'generate_lead' };
const shot = { path: 'foto.jpg', of: 'element' as const };

const hit = (params: Record<string, string>): TrackingHit => ({
  platform: 'ga4',
  label: 'GA4',
  category: 'analytics',
  accountId: 'G-PRUEBA0001',
  event: 'generate_lead',
  params,
  confidence: 1,
  matched: [],
  mechanism: 'beacon',
  bodyReadable: true,
  request: { url: 'https://www.google-analytics.com/g/collect', method: 'POST' },
  problems: [],
});

const result = (extra: Partial<QaEvidenceResult> = {}): QaEvidenceResult => ({
  itemId: 'i',
  sessionId: 's',
  passed: true,
  expectedEvent: 'generate_lead',
  observedDataLayer: [],
  context: { route: '/contacto', viewport: 'mobile', response: 'simulated', screenshot: shot },
  ...extra,
});

describe('buildEvidence', () => {
  it('guarda por plataforma lo que salió, con los datos personales ocultos', () => {
    const [evidence, ...rest] = buildEvidence(
      result({
        tracking: {
          hits: [hit({ form: 'alta', email: 'ana@ejemplo.com', phone: '987654321', access_token: 'abc' })],
          unknownRequests: [],
          knownVendors: [],
          abortedBodies: 0,
        },
      }),
      spec,
      'passed',
      'huella'
    );
    expect(rest).toEqual([]);
    expect(evidence).toMatchObject({
      event: 'generate_lead',
      platform: 'ga4',
      route: '/contacto',
      viewport: 'mobile',
      response: 'simulated',
      status: 'passed',
      fingerprint: 'huella',
      screenshot: shot,
      parameters: { form: 'alta', email: '[oculto]', phone: '[oculto]', access_token: '[oculto]' },
    });
    expect(Date.parse(evidence!.at)).not.toBeNaN();
  });

  it('sin envío a una plataforma, toma la entrada de la capa de datos y aplana sus datos', () => {
    const [evidence] = buildEvidence(
      result({
        observedDataLayer: [
          {
            event: 'custom.track',
            event_name: 'generate_lead',
            event_data: { plan: 'a', user: { email: 'ana@ejemplo.com' } },
            'gtm.uniqueEventId': 3,
          },
        ],
      }),
      spec,
      'passed',
      'h'
    );
    expect(evidence).toMatchObject({ platform: 'dataLayer', parameters: { plan: 'a', 'user.email': '[oculto]' } });
  });

  it('lo que no pasó nunca lleva captura; bloqueado o sin correr no lleva datos', () => {
    for (const status of ['failed', 'blocked', 'not_run'] as const) {
      const [evidence] = buildEvidence(
        result({ passed: false, observedDataLayer: [{ event: 'generate_lead', plan: 'a' }] }),
        spec,
        status,
        'h'
      );
      expect(evidence!.status).toBe(status);
      expect(evidence!.screenshot).toBeUndefined();
      expect(evidence!.parameters).toEqual(status === 'failed' ? { plan: 'a' } : {});
    }
  });

  it('sin contexto del navegador usa la ruta y el tamaño de la prueba', () => {
    const [evidence] = buildEvidence(result({ context: undefined }), { ...spec, viewport: 'mobile' }, 'passed', 'h');
    expect(evidence).toMatchObject({ route: '/contacto', viewport: 'mobile', response: 'none' });
  });
});

describe('pendientes', () => {
  it('la evidencia deja de valer si cambia la huella y la reemplaza el resultado siguiente', async () => {
    const { id } = await registerPendingItem('demo', 'ws', { entityType: 'tag', entityId: '1', entityName: 'A' }, spec);
    const evidence = buildEvidence(result(), spec, 'passed', 'h1');
    await updatePendingItemQaResult(id, 'approved', null, 'h1', evidence);
    const item = await getPendingItem(id);
    expect(currentEvidence(item, 'h1')).toEqual(evidence);
    expect(currentEvidence(item, 'h2')).toEqual([]);
    await updatePendingItemQaResult(id, 'pending', null);
    expect((await getPendingItem(id)).evidence).toEqual(evidence);
    await updatePendingItemQaResult(id, 'in_review', null);
    expect((await getPendingItem(id)).evidence).toBeUndefined();
  });
});
