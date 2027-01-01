/**
 * Herramientas browser_* de docs/API.md, con la firma exacta documentada ahí. El QA corre con Playwright
 * sobre el environment que arma `gtm_bind_qa_environment` (gtm.tools.ts), una función interna.
 */
import type { NetworkCallView } from '../../browser/network-view.js';
import type { SimulationRule } from '../../browser/simulation-types.js';
import {
  findElement,
  getSessionDataLayer,
  getSessionNetworkCalls,
  runEventConfigPreview,
  runQaSuite,
  takeSessionScreenshot,
  type FindElementResult,
} from '../../browser/runner.js';
import { cleanResult, cleanTree } from '../../qa/clean-value.js';
import type { BrowserRunQaSuiteConfig, DataLayerEvent, Interaction, QASuiteResult } from '../../browser/types.js';

export async function browser_run_qa_suite(config: BrowserRunQaSuiteConfig): Promise<QASuiteResult[]> {
  return runQaSuite(config);
}

/**
 * Valida un `EventConfig` contra la página real, sin tocar GTM: nunca crea versión, nunca liga un
 * environment y nunca inyecta `gtm_auth`/`gtm_preview`. Ver `runEventConfigPreview`.
 */
export async function browser_preview_event_config(
  baseUrl: string,
  eventConfig: Record<string, unknown>,
  interactions: Interaction[],
  expectedEvent: string,
  simulate?: SimulationRule[]
): Promise<QASuiteResult> {
  return cleanResult(
    await runEventConfigPreview({
      baseUrl,
      eventConfig,
      interactions,
      expectedEvent,
      ...(simulate ? { simulate } : {}),
    })
  );
}

export async function browser_find_element(
  baseUrl: string,
  description: string,
  mode?: 'single' | 'pattern'
): Promise<FindElementResult> {
  return findElement(baseUrl, description, mode);
}

export async function browser_get_datalayer(sessionId: string): Promise<DataLayerEvent[]> {
  return cleanTree(await getSessionDataLayer(sessionId)) as DataLayerEvent[];
}

export async function browser_get_network_calls(sessionId: string, filter: string): Promise<NetworkCallView[]> {
  return getSessionNetworkCalls(sessionId, filter);
}

export async function browser_screenshot(sessionId: string): Promise<{ path: string }> {
  return takeSessionScreenshot(sessionId);
}
