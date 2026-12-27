/**
 * Heurística de bloqueo externo (CAPTCHA, detección de bot, navegación que
 * nunca resuelve), compartida entre `qa/failure-classifier.ts` y `findElement`,
 * que busca elementos antes de que exista un tag.
 *
 * Por substring sobre el mensaje de error de Playwright, igual de
 * imperfecta en los dos usos: Playwright no da un código estructurado para
 * esto. Ante la duda, no es un bloqueo — el llamador decide qué hacer con
 * `false` (reintentar, clasificar como otra cosa, etc.).
 */
const EXTERNAL_BLOCK_PATTERN =
  /captcha|are you (a )?human|verify you are (a )?human|unusual traffic|automated queries|access denied|forbidden|checking your browser|cloudflare|net::err_|page\.goto:.*timeout/i;

/** Páginas de verificación que el sitio muestra en vez de la suya. «reCAPTCHA» no cuenta: aparece en formularios normales. */
const BLOCK_PAGE_PATTERN =
  /just a moment|security verification|verify(ing)? (that )?you are (a )?human|are you a (human|robot)|unusual traffic|checking your browser|attention required|access denied|pardon our interruption|enable javascript and cookies to continue|un momento…|verificaci[oó]n de seguridad en curso|acceso denegado|error code 5\d\d/i;

export function looksLikeBlockPage(text: string): boolean {
  return BLOCK_PAGE_PATTERN.test(text);
}

export function looksLikeExternalBlock(message: string): boolean {
  return EXTERNAL_BLOCK_PATTERN.test(message);
}
