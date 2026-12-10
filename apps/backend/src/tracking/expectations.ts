/**
 * Chequeo de `platformExpectations` contra los hits detectados (ver tracking/types.ts).
 *
 * Es el puente entre el contrato del item y la red: el item dice "espero un hit
 * de GA4 con el evento X y estos parámetros" y acá se decide si pasó, con un
 * mensaje distinto para cada caso de falla porque cada uno se arregla distinto:
 *
 *  - **No hay hit de esa plataforma** → el tag no disparó (o el host no es el esperado).
 *  - **Hay hit pero con otra cuenta** → se creó con el ID equivocado (o hay dos conexiones).
 *  - **Hay hit de la cuenta correcta pero el cuerpo quedó abortado** → la
 *    plataforma y el ID están confirmados, pero el evento y los parámetros NO se
 *    pueden verificar; decirlo así evita el falso "no disparó" (caso real del
 *    click que navega).
 *  - **Hay hit completo pero el evento/parámetros no coinciden** → bug real de config.
 */
import type { PlatformExpectation, TrackingHit } from './types.js';

export function checkPlatformExpectations(
  hits: readonly TrackingHit[],
  expectations: readonly PlatformExpectation[]
): string[] {
  const problems: string[] = [];

  for (const expectation of expectations) {
    const ofPlatform = hits.filter((hit) => hit.platform === expectation.platform);
    if (ofPlatform.length === 0) {
      problems.push(`No se vio ningún hit de ${expectation.platform} en la red`);
      continue;
    }

    if (expectation.accountId) {
      const withAccount = ofPlatform.filter((hit) => hit.accountId === expectation.accountId);
      if (withAccount.length === 0) {
        const vistas = [...new Set(ofPlatform.map((hit) => hit.accountId ?? '(sin ID)'))].join(', ');
        problems.push(
          `Se vio ${expectation.platform} pero con otro ID: esperaba "${expectation.accountId}" y llegó ${vistas}`
        );
        continue;
      }
      const needsDetails = Boolean(expectation.event || (expectation.params && Object.keys(expectation.params).length > 0));
      const legible = withAccount.filter((hit) => hit.bodyReadable);
      if (legible.length === 0 && needsDetails) {
        problems.push(
          `El hit de ${expectation.platform} con el ID "${expectation.accountId}" salió, pero su cuerpo quedó ILEGIBLE (request abortada por la navegación): no se pudo verificar evento ni parámetros`
        );
        continue;
      }
      checkDetails(expectation, withAccount, problems);
      continue;
    }

    checkDetails(expectation, ofPlatform, problems);
  }

  return problems;
}

function checkDetails(
  expectation: PlatformExpectation,
  candidates: readonly TrackingHit[],
  problems: string[]
): void {
  if (expectation.event) {
    const conEvento = candidates.filter((hit) => hit.event === expectation.event);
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
      .map((hit) => `{${expectedParams.map(([key]) => `${key}: ${JSON.stringify(hit.params[key] ?? null)}`).join(', ')}}`)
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
