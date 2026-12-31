/** El tamaño del equipo con que se mira un sitio y la respuesta a su aviso de cookies. */
import type { BrowserContextOptions, Page } from 'playwright';

export type Viewport = 'desktop' | 'mobile';
export type ConsentChoice = 'accept' | 'reject';

const MOBILE_USER_AGENT =
  'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Mobile Safari/537.36';

export const contextOptionsFor = (viewport: Viewport = 'desktop'): BrowserContextOptions =>
  viewport === 'mobile'
    ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, userAgent: MOBILE_USER_AGENT }
    : { viewport: { width: 1280, height: 720 } };

/** Corre dentro de la página: marca el botón de la elección pedida dentro del aviso de cookies. */
function markConsentButton(choice: ConsentChoice): boolean {
  const KNOWN = {
    accept:
      '#onetrust-accept-btn-handler, #CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll, #CybotCookiebotDialogBodyButtonAccept, #didomi-notice-agree-button, .cc-allow',
    reject:
      '#onetrust-reject-all-handler, #CybotCookiebotDialogBodyButtonDecline, #didomi-notice-disagree-button, .cc-deny',
  };
  const WORDS = {
    accept:
      /^(acept|(sí|si),? acepto|accept|allow all|permitir|agree|i (agree|accept)|consent(ir)?$|de acuerdo|estoy de acuerdo|entendido|got it|ok$|aceitar|concordo)/i,
    reject:
      /^(rechaz|reject|decline|deny|denegar|refus|recus|rejeitar|no (acept|consentir)|do not consent|(solo|sólo|only|apenas) .*(necesari|esencial|necessary|essential)|necessary only)/i,
  };
  // Una ventana que nombra las cookies puede ser la de un pago: aceptar ahí compromete a algo más.
  const COMMITS =
    /\b(pag(ar|o)|compr|pedido|orden|solicitud|oferta|suscri|registr|elimin|borr|envi|cerrar (la )?sesi|pay|buy|order|purchase|checkout|request|offer|subscri|sign ?(up|out)|log ?out|register|delete|remove|send|submit)/i;
  const visible = (element: Element) => {
    const box = element.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && getComputedStyle(element).visibility !== 'hidden';
  };
  const BANNERS =
    '[id*=cookie i], [class*=cookie i], [id*=consent i], [class*=consent i], [id*=gdpr i], [class*=gdpr i], [role=dialog], [aria-modal=true]';
  // Fuera de los avisos conocidos, un botón que envía un formulario o un enlace a otra página hace
  // algo más que responder: por sus palabras no se distingue de un registro.
  const acts = (element: Element) => {
    const link = element.closest('a[href]');
    // `#`, `#!` y `javascript:` se quedan en la página; `#/pago` es una ruta.
    if (link && !/^(#(?!!?\/)|javascript:)/i.test(link.getAttribute('href')!.trim())) return true;
    const button = element.closest('button, input') as HTMLButtonElement | null;
    const type = (button?.getAttribute('type') ?? '').toLowerCase();
    const submits =
      type === 'submit' || type === 'image' || (button?.tagName === 'BUTTON' && type !== 'button' && type !== 'reset');
    return Boolean(button && submits && (button.form ?? button.closest('form')));
  };
  // `<html class="cookies">` o el contenedor de toda la página no son el aviso. Uno fijo sí puede tener su propio pie.
  const isWholePage = (element: Element) =>
    element === document.body ||
    element === document.documentElement ||
    (!element.matches('[role=dialog], [aria-modal=true]') &&
      element.querySelector(
        ['fixed', 'sticky'].includes(getComputedStyle(element).position) ? 'main, nav' : 'main, nav, footer'
      ) !== null);
  const namesOf = (element: Element) =>
    [element.textContent, ...['value', 'aria-label', 'title'].map((name) => element.getAttribute(name))].join(' ');
  // Usercentrics y otros ponen el aviso dentro de un componente web.
  const roots: Array<Document | ShadowRoot> = [document];
  for (const root of roots)
    for (const element of root.querySelectorAll('*')) if (element.shadowRoot) roots.push(element.shadowRoot);
  const all = (selector: string) => roots.flatMap((root) => [...root.querySelectorAll(selector)]);
  const known = all(KNOWN[choice]).find(visible);
  const banners = all(BANNERS).filter(
    (element) => !isWholePage(element) && /cookie|consent/i.test(element.textContent ?? '')
  );
  const found =
    known ??
    banners
      .flatMap((banner) => [...banner.querySelectorAll('button, [role=button], a, input[type=button]')])
      .find(
        (element) =>
          visible(element) &&
          !acts(element) &&
          !COMMITS.test(namesOf(element)) &&
          WORDS[choice].test((element.textContent || element.getAttribute('value') || '').trim())
      );
  found?.setAttribute('data-gtm-agent-consent', '');
  return Boolean(found);
}

/** Devuelve si había un aviso y se respondió. */
export async function answerConsent(page: Page, choice: ConsentChoice): Promise<boolean> {
  if (!(await page.evaluate(markConsentButton, choice).catch(() => false))) return false;
  await page.click('[data-gtm-agent-consent]', { timeout: 2_000 }).catch(() => {});
  await page.waitForTimeout(300);
  return true;
}
