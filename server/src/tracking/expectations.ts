/**
 * Chequeo de `platformExpectations` contra los hits detectados (ver tracking/types.ts).
 *
 * Es el puente entre el contrato del item y la red: el item dice "espero un hit
 * de GA4 con el evento X y estos parámetros" y aquí se decide si pasó, con un
 * mensaje distinto para cada caso de falla porque cada uno se arregla distinto:
 *
 *  - **No hay hit de esa plataforma** → el tag no disparó (o el host no es el esperado).
 *  - **Solo se vio la llamada al código del píxel** → no prueba que haya enviado nada:
 *    queda sin comprobar.
 *  - **Hay hit pero con otra cuenta** → se creó con el ID equivocado (o hay dos conexiones).
 *  - **Hay hit de la cuenta correcta pero el cuerpo quedó abortado** → la
 *    plataforma y el ID están confirmados, pero el evento y los parámetros NO se
 *    pueden verificar; decirlo así evita el falso "no disparó" (pasa con un
 *    click que navega). No aplica si el evento viaja en la URL: GA4 manda ahí un
 *    envío de un solo evento, con el cuerpo vacío.
 *  - **Hay hit completo pero el evento/parámetros no coinciden** → error de configuración.
 */
import type { PlatformExpectation, TrackingHit } from './types.js';

/** Ads y Floodlight envían el número de la cuenta sin el `AW-` o `DC-` con que se muestra. */
const bareAccount = (id: string | null | undefined) => (id ?? '').trim().replace(/^(AW|DC)-/i, '');
const sameAccount = (a: string | null, b: string | undefined) => bareAccount(a) === bareAccount(b);

/** El píxel de TikTok puede enviar `Purchase` como `CompletePayment`. */
export function sameEvent(platform: string, a: string | null | undefined, b: string | null | undefined): boolean {
  const name = (event: string | null | undefined) =>
    platform === 'tiktok' && event === 'Purchase' ? 'CompletePayment' : event;
  return Boolean(a) && name(a) === name(b);
}

/** Con esto empieza el problema de un píxel que se llamó y cuyo envío no se vio. */
export const SEND_NOT_SEEN = 'Sin comprobar: la página llamó al píxel de';

/** Una llamada al código del píxel no es un envío. */
export const isSent = (hit: TrackingHit): boolean => hit.mechanism !== 'js';

/** Envíos que cumplen lo esperado. */
export function countMatchingHits(hits: readonly TrackingHit[], expectations: readonly PlatformExpectation[]): number {
  return hits.filter((hit) =>
    expectations.some((expectation) => checkPlatformExpectations([hit], [expectation]).length === 0)
  ).length;
}

export function checkPlatformExpectations(
  hits: readonly TrackingHit[],
  expectations: readonly PlatformExpectation[]
): string[] {
  const problems: string[] = [];

  for (const expectation of expectations) {
    const found = checkExpectation(hits.filter(isSent), expectation);
    const wasCalled =
      found.length > 0 &&
      checkExpectation(
        hits.filter((hit) => !isSent(hit)),
        expectation
      ).length === 0;
    problems.push(
      ...(wasCalled
        ? [`${SEND_NOT_SEEN} ${expectation.platform} con lo esperado, pero no se vio salir el envío`]
        : found)
    );
  }

  return problems;
}

function checkExpectation(hits: readonly TrackingHit[], expectation: PlatformExpectation): string[] {
  const ofPlatform = hits.filter((hit) => hit.platform === expectation.platform);
  if (ofPlatform.length === 0) {
    return [`No se vio ningún hit de ${expectation.platform} en la red`];
  }

  if (expectation.accountId) {
    const withAccount = ofPlatform.filter((hit) => sameAccount(hit.accountId, expectation.accountId));
    if (withAccount.length === 0) {
      const vistas = [...new Set(ofPlatform.map((hit) => hit.accountId ?? '(sin ID)'))].join(', ');
      return [`Se vio ${expectation.platform} pero con otro ID: esperaba "${expectation.accountId}" y llegó ${vistas}`];
    }
    const details: string[] = [];
    checkDetails(expectation, withAccount, details);
    // Si falta algo y hay un envío sin leer, pudo ir ahí: no se afirma que el tag esté mal.
    const unreadable = withAccount.some((hit) => !hit.bodyReadable && !hit.event);
    return details.length > 0 && unreadable
      ? [
          `El hit de ${expectation.platform} con el ID "${expectation.accountId}" salió, pero su cuerpo quedó ILEGIBLE (request abortada por la navegación): no se pudo verificar evento ni parámetros`,
        ]
      : details;
  }

  const problems: string[] = [];
  checkDetails(expectation, ofPlatform, problems);
  return problems;
}

function checkDetails(expectation: PlatformExpectation, candidates: readonly TrackingHit[], problems: string[]): void {
  if (expectation.event) {
    const conEvento = candidates.filter((hit) => sameEvent(hit.platform, hit.event, expectation.event));
    if (conEvento.length === 0) {
      const vistos = [...new Set(candidates.map((hit) => hit.event ?? '(sin evento)'))].join(', ');
      problems.push(
        `El hit de ${expectation.platform} llegó con otro evento: esperaba "${expectation.event}" y llegaron ${vistos}`
      );
      return;
    }
    candidates = conEvento;
  }

  const expectedParams = Object.entries(expectation.params ?? {});
  if (expectedParams.length === 0) return;

  const conParams = candidates.filter((hit) =>
    expectedParams.every(([key, value]) => normalize(hit.params[key]) === normalize(value))
  );
  if (conParams.length === 0) {
    const detalle = candidates
      .map(
        (hit) => `{${expectedParams.map(([key]) => `${key}: ${JSON.stringify(hit.params[key] ?? null)}`).join(', ')}}`
      )
      .join(' | ');
    problems.push(
      `El hit de ${expectation.platform} no trae los parámetros esperados (${expectedParams
        .map(([key, value]) => `${key}=${value}`)
        .join(', ')}). Valores observados: ${detalle}`
    );
  }
}

/**
 * Comparación robusta de valores: el payload ya viene decodificado
 * (`payload.ts`), así que acá solo se normaliza el espaciado.
 */
function normalize(value: string | undefined): string {
  return (value ?? '').replace(/\s+/g, ' ').trim();
}
