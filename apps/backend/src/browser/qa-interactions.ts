/**
 * Interacciones del QA de navegador y esperas al motor del SDK de tracking antes de interactuar.
 */
import { type Page } from 'playwright';
import type { Interaction, QaSuiteItem } from './types.js';
import { gotoPublicUrl } from './navigation-guard.js';

export async function performInteraction(page: Page, interaction: Interaction): Promise<void> {
  switch (interaction.type) {
    case 'goto':
      await gotoPublicUrl(page, interaction.url);
      return;
    case 'click':
      await page.click(interaction.selector);
      return;
    case 'fill':
      await page.fill(interaction.selector, interaction.value);
      return;
    case 'wait':
      await page.waitForTimeout(interaction.ms);
      return;
  }
}

/**
 * Espera a que el tag de evento quede REGISTRADO en el engine del SDK antes de
 * interactuar. Sin esta espera, el click del QA puede ocurrir ANTES del
 * registro y perderse — un falso negativo que no dice nada sobre el tag (un
 * visitante real clickea mucho después de que la página cargó). No aplica a
 * items sin `eventConfig` (tags que no pasan por el SDK, ej. GA4): ahí no hay
 * motor que esperar.
 *
 * La clave es `_events[eventConfig.id]`, no el `registerEvent` a secas: desde
 * que el tag del SDK instala el buzón de arranque (`window.trackerQueue` +
 * `window.tracker`, ver sdk/README.md) `registerEvent` existe desde Init, así
 * que esperar por él daría `true` mucho antes de que el engine tenga
 * listeners. `_events` sólo existe en el engine (`sdk/tracking-sdk.js`), así
 * que el buzón no puede producir un falso positivo. Y la clave es `config.id`
 * (no el snake_case del `name`): el SDK registra con
 * `this._events[config.id] = config`.
 */
export async function waitForTrackerRegistration(
  page: Page,
  eventConfig: { id?: string } | null | undefined,
  timeoutMs: number
): Promise<void> {
  const id = eventConfig?.id;
  if (typeof id !== 'string' || id === '') return;
  await page.waitForFunction(
    (eventId: string) => {
      const tracker = (globalThis as unknown as { tracker?: { registerEvent?: unknown; _events?: Record<string, unknown> } })
        .tracker;
      return Boolean(tracker?.registerEvent && tracker._events && tracker._events[eventId]);
    },
    id,
    { timeout: timeoutMs, polling: 100 }
  );
}

/**
 * Espera a que el engine del SDK esté en pie. No alcanza con que
 * `window.tracker.registerEvent` exista: el buzón de arranque del tag del SDK
 * lo expone desde Init (ver sdk/README.md), mientras que `_events` sólo lo
 * tiene el engine — es la señal que el buzón no puede falsificar.
 */
export async function waitForTrackerEngine(page: Page, timeoutMs: number): Promise<void> {
  await page.waitForFunction(
    () => Boolean((globalThis as unknown as { tracker?: { _events?: Record<string, unknown> } }).tracker?._events),
    undefined,
    { timeout: timeoutMs, polling: 100 }
  );
}

/**
 * Corre las interacciones del item esperando, antes de la primera que no sea
 * un `goto`, a que el tag de evento haya quedado registrado en el SDK (ver
 * `waitForTrackerRegistration`). Se re-espera después de cada recarga: el SDK
 * se pierde con la página y el tag vuelve a dispararse en la nueva.
 */
export async function runInteractionsWithSdkReady(
  page: Page,
  item: QaSuiteItem,
  interactions: Interaction[],
  timeoutMs: number
): Promise<void> {
  // Un evento nativo no pasa por el SDK: no hay registro que esperar, y
  // esperarlo haría fallar el QA en un contenedor que no tiene el SDK.
  let needsRegistrationWait = item.taggingStyle !== 'native';
  for (const interaction of interactions) {
    if (interaction.type !== 'goto' && needsRegistrationWait) {
      await waitForTrackerRegistration(page, item.eventConfig, timeoutMs);
      needsRegistrationWait = false;
    }
    await performInteraction(page, interaction);
    if (interaction.type === 'goto') needsRegistrationWait = item.taggingStyle !== 'native';
  }
}
