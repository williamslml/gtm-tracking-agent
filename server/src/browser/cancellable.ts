import { withBrowserLock, type BrowserJobPriority } from './browser-lock.js';
import { closeAllQaSessions, withJobSignal } from './sessions.js';

/**
 * Trabajo de navegador que se puede cancelar sin dejar ventanas abiertas. Escucha la cancelación recién
 * al obtener el turno: antes cerraría el navegador de otro trabajo. Lo que haya dado un trabajo
 * cancelado se descarta, porque el navegador se cerró a la mitad.
 */
export function withCancellableBrowser<T>(
  priority: BrowserJobPriority,
  signal: AbortSignal | undefined,
  job: () => Promise<T>
): Promise<T> {
  return withBrowserLock(priority, async () => {
    signal?.throwIfAborted();
    const stop = () => void closeAllQaSessions();
    signal?.addEventListener('abort', stop, { once: true });
    try {
      const result = await withJobSignal(signal, job);
      signal?.throwIfAborted();
      return result;
    } catch (error) {
      signal?.throwIfAborted();
      throw error;
    } finally {
      signal?.removeEventListener('abort', stop);
      // Lo que se terminó de abrir mientras se cancelaba.
      if (signal?.aborted) await closeAllQaSessions();
    }
  });
}
