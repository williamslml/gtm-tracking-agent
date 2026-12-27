/** Captura del elemento que se eligió al crear el evento, para reconocerlo en Pendientes. */
import { getSessionDiscoveryScreenshot } from '../browser/runner.js';
import { saveImageEvidence } from '../store/evidence.js';
import type { DiscoveryScreenshot } from './types.js';

export async function resolveDiscoveryScreenshot(discoverySessionId?: string): Promise<DiscoveryScreenshot | null> {
  const screenshot = discoverySessionId ? getSessionDiscoveryScreenshot(discoverySessionId) : undefined;
  return screenshot ? { file: saveImageEvidence(screenshot), capturedAt: new Date().toISOString() } : null;
}
