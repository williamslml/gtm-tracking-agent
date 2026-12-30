/**
 * Interacciones del QA de navegador y esperas al motor del SDK de tracking antes de interactuar.
 */
import { type Page } from 'playwright';
import type { Interaction, QaSuiteItem } from './types.js';
import { gotoPublicUrl } from './navigation-guard.js';
import { forgetPreviousPages } from './datalayer.js';
import { throwIfJobCancelled } from './sessions.js';

export async function performInteraction(page: Page, interaction: Interaction): Promise<void> {
  // El cierre del navegador tarda: sin esto, un clic podría salir después de cancelar.
  throwIfJobCancelled();
  switch (interaction.type) {
    case 'goto':
      await gotoPublicUrl(page, interaction.url);
      forgetPreviousPages(page);
      return;
    case 'click':
      await page.click(interaction.selector);
      return;
    case 'fill':
      try {
        await page.fill(interaction.selector, interaction.value);
      } catch (error) {
        // En una lista desplegable no se escribe: se elige la opción con ese valor o ese texto.
        if (!(error instanceof Error) || !error.message.includes('Element is not an <input>')) throw error;
        await page.selectOption(interaction.selector, interaction.value);
      }
      return;
    case 'wait':
      await page.waitForTimeout(interaction.ms);
      return;
    case 'advance':
      // Adelanta el reloj del SDK en esta página, para probar un vencimiento sin esperarlo.
      await page.evaluate(
        (ms) =>
          (globalThis as unknown as { tracker?: { advanceTime?: (ms: number) => void } }).tracker?.advanceTime?.(ms),
        interaction.ms
      );
      return;
  }
}

/** Una persona sale del campo al terminar de escribir, y ahí ocurre `change`. Solo al final: antes cerraría una lista de sugerencias. */
export async function leaveLastField(page: Page, interactions: readonly Interaction[]): Promise<void> {
  if (interactions.at(-1)?.type !== 'fill') return;
  await page.evaluate(() =>
    (globalThis as unknown as { document: { activeElement?: { blur?: () => void } } }).document.activeElement?.blur?.()
  );
}

/** Un duplicado puede llegar un momento después del primero: contar en cuanto llega ese lo daría por bueno. */
export async function waitForLateHits(page: Page): Promise<void> {
  await page.waitForTimeout(Number(process.env.QA_TRACKING_GRACE_MS ?? 1500)).catch(() => {});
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
 * listeners. `_events` solo existe en el engine (`sdk/tracking-sdk.js`), así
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
  const registration = page.waitForFunction(
    (eventId: string) => {
      type Registry = Record<string, unknown>;
      const tracker = (
        globalThis as unknown as {
          tracker?: { registerEvent?: unknown; _events?: Registry; _flows?: Registry; _multiTriggerState?: Registry };
        }
      ).tracker;
      // Un evento con pasos se guarda como flujo, y uno con varios disparadores, con un id por cada uno.
      return Boolean(
        tracker?.registerEvent &&
        tracker._events &&
        (tracker._events[eventId] || tracker._flows?.[eventId] || tracker._multiTriggerState?.[eventId])
      );
    },
    id,
    { timeout: timeoutMs, polling: 100 }
  );
  try {
    await registration;
  } catch (error) {
    if (!(error instanceof Error) || error.name !== 'TimeoutError') throw error;
    throw new Error(
      `Timeout: el SDK de la página no registró el evento "${id}" en ${timeoutMs / 1000} segundos. Revisa que el tag del evento dispare en esa página.`,
      { cause: error }
    );
  }
}

/**
 * Espera a que el engine del SDK esté en pie. No alcanza con que
 * `window.tracker.registerEvent` exista: el buzón de arranque del tag del SDK
 * lo expone desde Init (ver sdk/README.md), mientras que `_events` solo lo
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
  timeoutMs: number,
  beforeInteraction?: (interaction: Interaction, index: number) => Promise<void>
): Promise<void> {
  // Un evento nativo no pasa por el SDK: no hay registro que esperar, y
  // esperarlo haría fallar el QA en un contenedor que no tiene el SDK.
  let needsRegistrationWait = item.taggingStyle !== 'native';
  for (const [index, interaction] of interactions.entries()) {
    if (interaction.type !== 'goto' && needsRegistrationWait) {
      await waitForTrackerRegistration(page, item.eventConfig, timeoutMs);
      needsRegistrationWait = false;
    }
    await beforeInteraction?.(interaction, index);
    await performInteraction(page, interaction);
    if (interaction.type === 'goto') needsRegistrationWait = item.taggingStyle !== 'native';
  }
  await leaveLastField(page, interactions);
}
