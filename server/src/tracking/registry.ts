/**
 * Registry de providers: pre-filtro, puntaje y resolución de ambigüedad
 * (ver tracking/types.ts).
 *
 * Flujo por request:
 *  1. **Pre-filtro barato**: si el host no pertenece a ningún provider, se saltea
 *     sin parsear nada (la mayoría de los requests de una página son assets).
 *  2. **Parseo único** del payload (`payload.ts`) — nadie más lee el cuerpo.
 *  3. **Un hit por batch**: GA4 agrupa varios hits en un POST separados por
 *     `\r\n`, así que un request puede producir N eventos. Cada batch se evalúa
 *     contra cada provider candidato.
 *  4. **Resolución**: se descartan los matches por debajo del piso del provider
 *     (`confidenceFloor`, default 0.6) y, si dos providers matchean, gana el de
 *     mayor confianza; a igual confianza, el más específico (más señales), y si
 *     sigue empatado, el orden de la lista de providers (determinista y estable).
 *
 * **Anti-falso-positivo**: el piso + la exigencia de host **y** path + los
 * `queryPatterns` por provider (idea de PixelTracer, MIT) son las tres barreras.
 * Un host suelto nunca alcanza para reportar un hit.
 */
import { isIgnorableThirdParty, knownThirdPartyVendor } from './catalog.js';
import { analyzeJsCalls, type QaJsCall } from './js-hooks.js';
import { parsePayload } from './payload.js';
import { TRACKING_PROVIDERS } from './providers/index.js';
import { hostnameOf } from './providers/shared.js';
import {
  DEFAULT_CONFIDENCE_FLOOR,
  type ParsedPayload,
  type TrackingAnalysis,
  type TrackingHit,
  type TrackingProvider,
  type TrackingRequest,
} from './types.js';

function hostBelongsTo(provider: TrackingProvider, hostname: string): boolean {
  return provider.hosts.some((candidate) => {
    const host = candidate.toLowerCase();
    return hostname === host || hostname.endsWith(`.${host}`);
  });
}

/** Providers candidatos para ese host (pre-filtro). */
function providersForHost(hostname: string): TrackingProvider[] {
  if (!hostname) return [];
  return TRACKING_PROVIDERS.filter((provider) => hostBelongsTo(provider, hostname));
}

/**
 * El píxel de X manda cada evento dos veces, a `t.co` y a `analytics.twitter.com`: cada par es un solo envío. Se
 * empareja uno con uno, así dos eventos iguales siguen siendo dos.
 */
function withoutXTwins(hits: readonly TrackingHit[]): TrackingHit[] {
  const unpaired = new Map<string, number>();
  return hits.filter((hit) => {
    if (hit.platform !== 'x_ads') return true;
    const isShort = hostnameOf(hit.request.url) === 't.co';
    const event = JSON.stringify([hit.accountId, hit.event, hit.params]);
    const twin = `${!isShort} ${event}`;
    const waiting = unpaired.get(twin) ?? 0;
    if (waiting > 0) {
      unpaired.set(twin, waiting - 1);
      return false;
    }
    unpaired.set(`${isShort} ${event}`, (unpaired.get(`${isShort} ${event}`) ?? 0) + 1);
    return true;
  });
}

/** Payload acotado a un solo hit del request (para GA4 con varios en un POST). */
function payloadForBatch(payload: ParsedPayload, batch: Record<string, string>): ParsedPayload {
  return { ...payload, params: batch, batches: [batch] };
}

export interface AnalyzeOptions {
  /** Host del sitio auditado: lo que es primera parte no se reporta. */
  firstPartyHost?: string | null;
  /** Pisos de confianza por plataforma (default: `DEFAULT_CONFIDENCE_FLOOR`). */
  confidenceFloors?: Partial<Record<string, number>>;
  /**
   * Llamadas a los globals de los SDK capturadas en la página
   * (`tracking/js-hooks.ts`). Segunda fuente del mismo evento: cubre los hits
   * que no salen por red o cuyo cuerpo queda ilegible.
   */
  jsCalls?: readonly QaJsCall[];
}

export function analyzeTrackingRequests(
  requests: readonly TrackingRequest[],
  options: AnalyzeOptions = {}
): TrackingAnalysis {
  const hits: TrackingHit[] = [];
  const unknown = new Map<string, { host: string; count: number; sampleUrl: string }>();
  const known = new Map<string, { host: string; label: string; count: number }>();
  let abortedBodies = 0;

  for (const request of requests) {
    const hostname = hostnameOf(request.url);
    if (!hostname) continue;
    const candidates = providersForHost(hostname);

    if (request.aborted && request.method.toUpperCase() === 'POST' && !request.body) abortedBodies += 1;

    if (candidates.length === 0) {
      // No es de nuestras plataformas: se clasifica para el reporte (nombre de
      // vendor si lo conocemos, o desconocido) salvo primera parte / ruido.
      if (hostname === options.firstPartyHost || isIgnorableThirdParty(hostname)) continue;
      const vendor = knownThirdPartyVendor(hostname);
      if (vendor) {
        const entry = known.get(hostname) ?? { host: hostname, label: vendor, count: 0 };
        entry.count += 1;
        known.set(hostname, entry);
      } else if (hostname !== options.firstPartyHost) {
        const entry = unknown.get(hostname) ?? { host: hostname, count: 0, sampleUrl: request.url };
        entry.count += 1;
        unknown.set(hostname, entry);
      }
      continue;
    }

    const payload = parsePayload(request);
    for (const batch of payload.batches) {
      const single = payloadForBatch(payload, batch);
      const matches: Array<{ provider: TrackingProvider; confidence: number; matched: string[] }> = [];
      for (const provider of candidates) {
        const match = provider.match(request, single);
        if (!match) continue;
        const floor =
          options.confidenceFloors?.[provider.platform] ?? provider.confidenceFloor ?? DEFAULT_CONFIDENCE_FLOOR;
        if (match.confidence < floor) continue;
        matches.push({ provider, confidence: match.confidence, matched: match.matched });
      }
      if (matches.length === 0) continue;

      matches.sort((a, b) => {
        if (b.confidence !== a.confidence) return b.confidence - a.confidence;
        const specificity = b.matched.length - a.matched.length;
        if (specificity !== 0) return specificity;
        return TRACKING_PROVIDERS.indexOf(a.provider) - TRACKING_PROVIDERS.indexOf(b.provider);
      });

      const winner = matches[0];
      const parsed = winner.provider.parse(request, single);
      const hit: TrackingHit = {
        platform: winner.provider.platform,
        label: winner.provider.label,
        category: winner.provider.category,
        accountId: parsed.accountId,
        event: parsed.event,
        params: parsed.params,
        confidence: winner.confidence,
        matched: winner.matched,
        mechanism: single.mechanism,
        bodyReadable: single.bodyReadable,
        request: { url: request.url, method: request.method },
        problems: [],
      };
      hit.problems = winner.provider.validate(hit);
      hits.push(hit);
    }
  }

  /** Clave para no contar dos veces el mismo evento entre red y hooks de JS. */
  const claveDeHit = (hit: TrackingHit): string => [hit.platform, hit.accountId ?? '', hit.event ?? ''].join('|');
  const vistas = new Set(hits.map(claveDeHit));
  for (const hitJs of analyzeJsCalls(options.jsCalls ?? [])) {
    const clave = claveDeHit(hitJs);
    // Dos llamadas iguales del código son dos envíos: solo se descarta la que ya se vio en la red.
    if (vistas.has(clave)) continue;
    hits.push(hitJs);
  }

  /**
   * Clarity manda los envíos de datos a `e.clarity.ms/collect`, que **no llevan
   * el Project ID** (solo la carga de `clarity.ms/tag/<projectId>` lo trae). En vez
   * de reportarlos sin cuenta, se les asigna el Project ID ya visto en la MISMA
   * corrida: es la misma página y el mismo proyecto. Se hace acá y no en el
   * provider para no dejar estado entre corridas.
   */
  const projectIdClarity = hits.find((hit) => hit.platform === 'clarity' && hit.accountId)?.accountId ?? null;
  if (projectIdClarity) {
    for (const hit of hits) {
      if (hit.platform === 'clarity' && !hit.accountId) {
        hit.accountId = projectIdClarity;
        hit.problems = hit.problems.filter((problema) => !/Project ID/i.test(problema));
      }
    }
  }

  return {
    hits: withoutXTwins(hits),
    unknownRequests: [...unknown.values()].sort((a, b) => b.count - a.count),
    knownVendors: [...known.values()].sort((a, b) => b.count - a.count),
    abortedBodies,
  };
}
