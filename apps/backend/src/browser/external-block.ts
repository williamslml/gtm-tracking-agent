/**
 * Heurística de bloqueo externo (CAPTCHA, detección de bot, navegación que
 * nunca resuelve) — compartida entre `qa/failure-classifier.ts` (QA real,
 * después de que ya existe un tag) y `runner.ts`/`findElement` (antes de
 * que exista cualquier tag, ver ARCHITECTURE.md sección de selección visual
 * asistida). Es una noción de navegador, no de QA — vive acá, no en `qa/`.
 *
 * Por substring sobre el mensaje de error de Playwright, igual de
 * imperfecta en los dos usos: Playwright no da un código estructurado para
 * esto. Ante la duda, no es un bloqueo — el llamador decide qué hacer con
 * `false` (reintentar, clasificar como otra cosa, etc.).
 */
const EXTERNAL_BLOCK_PATTERN =
  /captcha|are you (a )?human|verify you are (a )?human|unusual traffic|automated queries|access denied|forbidden|checking your browser|cloudflare|net::err_|page\.goto:.*timeout/i;

export function looksLikeExternalBlock(message: string): boolean {
  return EXTERNAL_BLOCK_PATTERN.test(message);
}
