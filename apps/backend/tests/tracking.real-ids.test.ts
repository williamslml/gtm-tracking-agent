/**
 * Validación de formatos reales (ver `tracking/` y `tests/fixtures/platform-ids.json`).
 *
 * El fixture tiene IDs con **formato real** por plataforma (aportados por el
 * usuario: 157 en total). Se usan SOLO para esto: construir el hit sintético de
 * cada plataforma con esa forma y comprobar que
 *
 *  1. el provider la **reconoce** (host + path + `queryPatterns`), y
 *  2. extrae la cuenta tal cual, sin recortarla ni confundirla.
 *
 * Deliberadamente **no** se disparan hits con estos IDs: mandarían eventos a
 * propiedades de terceros. El QA de verdad usa IDs ficticios (el hit sale igual)
 * y, cuando importa que la plataforma lo reciba, la propiedad de prueba propia.
 */
import { describe, expect, it } from 'vitest';
import realIds from './fixtures/platform-ids.json' with { type: 'json' };
import { parsePayload } from '../src/tracking/payload.js';
import { TRACKING_PROVIDERS } from '../src/tracking/providers/index.js';
import { analyzeTrackingRequests } from '../src/tracking/registry.js';
import type { TrackingRequest } from '../src/tracking/types.js';

const ids = realIds as Record<string, string[]>;

/** URL/cuerpo sintético por plataforma, con el ID real de la lista. */
function syntheticRequest(platform: string, id: string): TrackingRequest {
  switch (platform) {
    case 'ga4':
      return { url: `https://www.google-analytics.com/g/collect?v=2&tid=${id}&en=page_view`, method: 'GET', resourceType: 'fetch' };
    case 'google_ads':
      return {
        url: `https://www.googleadservices.com/pagead/conversion/${id.replace(/^AW-/, '')}/?tid=${id}&label=AbCdEfGhIj-KLmNoPqRs&value=10&currency_code=USD`,
        method: 'GET',
        resourceType: 'image',
      };
    case 'floodlight':
      return {
        url: `https://fls.doubleclick.net/activityi;src=${id.replace(/^DC-/, '')};type=conv;cat=lead;ord=123`,
        method: 'GET',
        resourceType: 'image',
      };
    case 'bing_uet':
      return { url: `https://bat.bing.com/action/0?ti=${id}&ea=RegistroExitoso&ec=lead`, method: 'GET', resourceType: 'image' };
    case 'meta':
      return { url: `https://www.facebook.com/tr?id=${id}&ev=PageView&dl=https%3A%2F%2Fejemplo.com`, method: 'GET', resourceType: 'image' };
    case 'tiktok':
      return {
        url: 'https://analytics.tiktok.com/api/v1/track',
        method: 'POST',
        resourceType: 'fetch',
        body: JSON.stringify({ event: 'CompletePayment', context: { pixel: { code: id } } }),
      };
    case 'clarity':
      return { url: `https://www.clarity.ms/tag/${id}`, method: 'GET', resourceType: 'script' };
    case 'linkedin':
      return { url: `https://px.ads.linkedin.com/collect?pid=${id}&conversionId=9876543`, method: 'GET', resourceType: 'image' };
    default:
      throw new Error(`plataforma sin plantilla sintética: ${platform}`);
  }
}

describe('formatos reales por plataforma', () => {
  for (const [platform, valores] of Object.entries(ids)) {
    it(`${platform}: reconoce y extrae la cuenta en los ${valores.length} formatos reales`, () => {
      const fallos: string[] = [];

      for (const id of valores) {
        const request = syntheticRequest(platform, id);
        const payload = parsePayload(request);

        const provider = TRACKING_PROVIDERS.find((candidate) => candidate.platform === platform);
        expect(provider, `falta el provider de ${platform}`).toBeDefined();

        const match = provider!.match(request, payload);
        if (!match || match.confidence < (provider!.confidenceFloor ?? 0.6)) {
          fallos.push(`${id}: no matcheó (${JSON.stringify(payload.params).slice(0, 80)})`);
          continue;
        }

        const parsed = provider!.parse(request, payload);
        // El ID de Ads viaja en el PATH (`/pagead/conversion/<id>/`), así que la
        // cuenta extraída es el número, no el `AW-` completo (verificado con el
        // hit real del tag `awct`, 2026-09-19).
        const esperado =
          platform === 'floodlight'
            ? String(id).replace(/^DC-/, '')
            : platform === 'google_ads'
              ? String(id).replace(/^AW-/, '')
              : String(id);
        if (parsed.accountId !== esperado) {
          fallos.push(`${id}: cuenta extraída "${String(parsed.accountId)}"`);
          continue;
        }

        const analysis = analyzeTrackingRequests([request], { firstPartyHost: 'ejemplo.com' });
        const hit = analysis.hits.find((candidate) => candidate.platform === platform);
        if (!hit) {
          fallos.push(`${id}: el registry no lo reportó como hit de ${platform}`);
          continue;
        }
        const problemasDeId = hit.problems.filter((problem) => /forma inesperada|no trae/i.test(problem));
        if (problemasDeId.length > 0) fallos.push(`${id}: ${problemasDeId.join(' | ')}`);
      }

      expect(fallos, `${platform} con ${fallos.length} fallos:\n` + fallos.join('\n')).toEqual([]);
    });
  }
});
