/**
 * Implementación de las herramientas browser_* definidas en API.md.
 * Cada función debe respetar exactamente la firma documentada ahí.
 *
 * Fase 3 (ver ARCHITECTURE.md, "Fases de construcción"): QA de navegador
 * real vía Playwright, sobre el environment de Preview que arma
 * gtm_bind_qa_environment (gtm.tools.ts).
 */
import {
  findElement,
  getSessionDataLayer,
  getSessionNetworkCalls,
  runEventConfigPreview,
  runQaSuite,
  takeSessionScreenshot,
  type FindElementResult,
} from '../../browser/runner.js';
import { createElementPick, type PickPurpose, type TriggerType } from '../../browser/element-picks.js';
import type {
  BrowserRunQaSuiteConfig,
  DataLayerEvent,
  Interaction,
  NetworkCall,
  QASuiteResult,
} from '../../browser/types.js';

export async function browser_run_qa_suite(config: BrowserRunQaSuiteConfig): Promise<QASuiteResult[]> {
  return runQaSuite(config);
}

/**
 * Preview 1 (ARCHITECTURE.md 7.7) — valida un `EventConfig` contra la
 * página real, sin tocar GTM para nada. Ver `runEventConfigPreview`
 * (`browser/runner.ts`) para el detalle: nunca crea versión, nunca liga un
 * Environment, nunca inyecta `gtm_auth`/`gtm_preview`.
 */
export async function browser_preview_event_config(
  baseUrl: string,
  eventConfig: Record<string, unknown>,
  interactions: Interaction[],
  expectedEvent: string
): Promise<QASuiteResult> {
  return runEventConfigPreview({ baseUrl, eventConfig, interactions, expectedEvent });
}

export async function browser_find_element(
  baseUrl: string,
  description: string,
  mode?: 'single' | 'pattern'
): Promise<FindElementResult> {
  return findElement(baseUrl, description, mode);
}

export async function browser_get_datalayer(sessionId: string): Promise<DataLayerEvent[]> {
  return getSessionDataLayer(sessionId);
}

export async function browser_get_network_calls(sessionId: string, filter: string): Promise<NetworkCall[]> {
  return getSessionNetworkCalls(sessionId, filter);
}

export async function browser_screenshot(sessionId: string): Promise<{ path: string }> {
  return takeSessionScreenshot(sessionId);
}

/**
 * Selección visual asistida (ARCHITECTURE.md) — plan B exclusivo para
 * cuando browser_find_element/browser_preview_event_config devuelven
 * bloqueados. `requestedBy` llega siempre sobrescrito server-side por
 * restrictToolsToAccessibleProperties (ai/chat.ts), nunca del modelo — ver
 * comentario de `credential` en ese mismo archivo, mismo principio.
 */
export async function browser_request_manual_pick(
  propertyAlias: string,
  baseUrl: string,
  triggerType: TriggerType,
  purpose: PickPurpose,
  eventConfig: Record<string, unknown> | undefined,
  requestedBy: string
): Promise<{ pickId: string; link: string }> {
  const { id, link } = await createElementPick({
    propertyAlias,
    baseUrl,
    triggerType,
    purpose,
    draftEventConfig: eventConfig,
    requestedBy,
  });
  return { pickId: id, link };
}
