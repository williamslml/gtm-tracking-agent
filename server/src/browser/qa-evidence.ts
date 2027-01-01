/**
 * Lo que la corrida de un item deja como evidencia y solo se ve en el navegador: ruta, tamaño, origen de
 * la respuesta y la captura. La captura se guarda únicamente si la prueba pasó.
 */
import type { ElementHandle, Page, Request } from 'playwright';
import { saveImageEvidence } from '../store/evidence.js';
import { applyResponseSimulation } from './response-simulator.js';
import type { SimulationRule } from './simulation-types.js';
import type { Interaction, QaSuiteItem, QASuiteResult } from './types.js';

export interface QaItemSetup {
  viewport?: 'desktop' | 'mobile';
  simulate?: SimulationRule[];
}

export interface QaRunContext {
  /** Dónde ocurrió la acción, aunque después la página haya cambiado. */
  route: string;
  viewport: 'desktop' | 'mobile';
  response: 'real' | 'simulated' | 'none';
  screenshot?: { path: string; of: 'element' | 'page' };
}

export type QaEvidenceResult = QASuiteResult & { context?: QaRunContext };

const MARGIN = 24;
const MAX_CLIP = { width: 640, height: 480 };
const JPEG = { type: 'jpeg', quality: 70, scale: 'css', timeout: 3_000 } as const;

/** Nunca hace fallar la prueba: sin captura, la evidencia sigue valiendo. */
async function shootElement(page: Page, selector: string): Promise<Buffer | null> {
  let handle: ElementHandle | null = null;
  let previous: string[] | undefined;
  try {
    const target = page.locator(selector).first();
    if (!(await target.isVisible())) return null;
    await target.scrollIntoViewIfNeeded({ timeout: 1_000 });
    handle = await target.elementHandle({ timeout: 1_000 });
    if (!handle) return null;
    previous = await handle.evaluate((element) => {
      const { style } = element as unknown as { style: { outline: string; outlineOffset: string } };
      const before = [style.outline, style.outlineOffset];
      style.outline = '3px solid #e5007d';
      style.outlineOffset = '2px';
      return before;
    });
    const box = await handle.boundingBox();
    const view = page.viewportSize();
    if (!box || !view) return null;
    const x = Math.max(0, box.x - MARGIN);
    const y = Math.max(0, box.y - MARGIN);
    const width = Math.min(view.width - x, box.width + MARGIN * 2, MAX_CLIP.width);
    const height = Math.min(view.height - y, box.height + MARGIN * 2, MAX_CLIP.height);
    if (width <= 0 || height <= 0) return null;
    return await page.screenshot({ ...JPEG, clip: { x, y, width, height } });
  } catch {
    return null;
  } finally {
    if (previous) {
      await handle
        ?.evaluate((element, [outline, offset]) => {
          const { style } = element as unknown as { style: { outline: string; outlineOffset: string } };
          style.outline = outline!;
          style.outlineOffset = offset!;
        }, previous)
        .catch(() => {});
    }
  }
}

const save = (image: Buffer, of: 'element' | 'page') => ({
  path: saveImageEvidence(`data:image/jpeg;base64,${image.toString('base64')}`),
  of,
});

const pathOf = (url: string) => (URL.canParse(url) ? new URL(url).pathname : '/');

/** El elemento que la persona reconoce: el último que la prueba usa, o el del evento. */
function targetOf(item: QaSuiteItem): { index: number; selector: string | null } {
  const index = item.interactions.findLastIndex((step) => step.type === 'click' || step.type === 'fill');
  const step = item.interactions[index];
  if (step && 'selector' in step) return { index, selector: step.selector };
  const selector = item.eventConfig?.selector;
  return { index: -1, selector: typeof selector === 'string' && selector ? selector : null };
}

/** Se llama antes de navegar: aplica la simulación y observa la corrida. El equipo lo pone el contexto. */
export async function watchQaEvidence(page: Page, item: QaSuiteItem & QaItemSetup, baseUrl: string, capture: boolean) {
  const viewport = item.viewport ?? 'desktop';
  const simulation = item.simulate?.length ? await applyResponseSimulation(page, item.simulate) : null;

  const target = targetOf(item);
  let route = pathOf(baseUrl);
  let before: Buffer | null = null;
  let isActing = false;
  /** Pedidos que la acción hizo y cuya respuesta pudo decidir el evento. */
  const asked: Request[] = [];
  if (capture) {
    page.on('request', (request: Request) => {
      if (!isActing) return;
      const type = request.resourceType?.();
      if (type === 'fetch' || type === 'xhr' || (type === 'document' && request.method() !== 'GET'))
        asked.push(request);
    });
  }

  return {
    async beforeInteraction(interaction: Interaction, index: number): Promise<void> {
      if (!capture || interaction.type === 'goto') return;
      isActing = true;
      const url = page.url?.();
      if (url) route = pathOf(url);
      if (index === target.index && target.selector) before = await shootElement(page, target.selector);
    },
    async finish(result: QASuiteResult): Promise<QaEvidenceResult> {
      if (!capture) return result;
      if (item.interactions.length === 0 && page.url?.()) route = pathOf(page.url());
      const platforms = new Set(result.tracking?.hits.map((hit) => hit.request.url));
      const context: QaRunContext = {
        route,
        viewport,
        // Una regla que no coincidió con ningún pedido no simuló nada.
        response: asked.some((request) => simulation?.outcomeOf(request))
          ? 'simulated'
          : asked.some((request) => !platforms.has(request.url()))
            ? 'real'
            : 'none',
      };
      if (!result.passed) return { ...result, context };
      try {
        const element = target.selector ? await shootElement(page, target.selector) : null;
        // Si el elemento ya no está, sirve la que se tomó justo antes de usarlo.
        const own = element ?? before;
        context.screenshot = own ? save(own, 'element') : save(await page.screenshot(JPEG), 'page');
      } catch {
        // La página ya se cerró o no se puede fotografiar.
      }
      return { ...result, context };
    },
  };
}
