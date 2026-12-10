/**
 * Resuelve la foto de evidencia tomada al DESCUBRIR un elemento (nunca
 * durante QA, ver ARCHITECTURE.md junto a "Selección visual asistida") para
 * adjuntarla al registrar un pending item. El modelo ya tiene el id
 * (`sessionId` de browser_find_element o `pickId` de
 * browser_request_manual_pick) en su propio contexto desde que llamó a esa
 * tool — acá solo se usa ese id para ir a buscar la imagen, que nunca pasó
 * por el chat.
 *
 * Nunca lanza: cualquier id vencido, inexistente o de otra propiedad
 * simplemente no produce foto — es evidencia best-effort, no un requisito
 * para registrar el pending item.
 */
import { getSessionDiscoveryScreenshot } from '../browser/runner.js';
import { getElementPick } from '../browser/element-picks.js';
import type { DiscoveryScreenshot } from './types.js';

export async function resolveDiscoveryScreenshot(
  propertyAlias: string,
  discoverySessionId?: string,
  discoveryPickId?: string
): Promise<DiscoveryScreenshot | null> {
  if (discoverySessionId) {
    const screenshot = getSessionDiscoveryScreenshot(discoverySessionId);
    if (screenshot) {
      return { screenshot, capturedAt: new Date().toISOString(), source: 'automatic' };
    }
  }

  if (discoveryPickId) {
    const pick = await getElementPick(discoveryPickId).catch(() => null);
    if (pick && pick.propertyAlias === propertyAlias && pick.screenshot) {
      return {
        screenshot: pick.screenshot,
        capturedAt: (pick.fulfilledAt ?? new Date()).toISOString(),
        source: 'manual',
      };
    }
  }

  return null;
}
