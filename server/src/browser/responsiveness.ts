/**
 * Una página con un bucle infinito no contesta nunca, y leer de ella no tiene límite de tiempo propio: la
 * revisión se quedaría esperando. Se vigila cada página y se cierra la que deja de responder.
 */
import type { Page } from 'playwright';

export const PAGE_STOPPED =
  'La página dejó de responder durante la revisión. Ábrela en tu navegador para comprobar que funcione y vuelve a intentarlo.';

const stopped = new WeakSet<Page>();

export const hasStopped = (page: Page): boolean => stopped.has(page);

/** Más que los 30 s que puede tardar una navegación, durante la cual la página tampoco contesta. */
const limitMs = () => Number(process.env.QA_PAGE_HANG_MS ?? 45_000);

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref());

export async function watchResponsiveness(page: Page): Promise<void> {
  const limit = limitMs();
  while (!page.isClosed()) {
    await sleep(limit / 15);
    // Un error también es una respuesta: la página está navegando o se cerró.
    const answered = page
      .evaluate(() => true)
      .then(
        () => true,
        () => true
      );
    if (await Promise.race([answered, sleep(limit).then(() => false)])) continue;
    if (page.isClosed()) return;
    stopped.add(page);
    // Lo que esperaba a la página falla al cerrarla, y así la revisión termina.
    await page.close().catch(() => {});
    return;
  }
}
