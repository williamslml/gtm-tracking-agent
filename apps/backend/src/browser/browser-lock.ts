/**
 * Un solo trabajo de navegador a la vez entre el QA de Pendientes y la
 * validación en vivo del Catálogo. Cada uno abre su propio Chromium; si
 * corren juntos compiten por CPU y memoria en el equipo de la persona y las
 * esperas de la página dan falsos negativos.
 *
 * El QA tiene prioridad: una validación en espera nunca pasa delante de un QA
 * que también espera, porque el QA bloquea a alguien que está trabajando y la
 * validación no.
 */
export type BrowserJobPriority = 'qa' | 'validation';

interface Waiter {
  priority: BrowserJobPriority;
  start: () => void;
}

let busy = false;
const waiters: Waiter[] = [];

function next(): void {
  const index = waiters.findIndex((waiter) => waiter.priority === 'qa');
  const [waiter] = waiters.splice(index >= 0 ? index : 0, 1);
  if (!waiter) {
    busy = false;
    return;
  }
  waiter.start();
}

/** Corre `job` cuando el navegador quede libre y lo libera al terminar, falle o no. */
export function withBrowserLock<T>(priority: BrowserJobPriority, job: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const start = () => {
      job().then(resolve, reject).finally(next);
    };
    if (!busy) {
      busy = true;
      start();
      return;
    }
    waiters.push({ priority, start });
  });
}

/** Solo para tests. */
export function resetBrowserLockForTests(): void {
  busy = false;
  waiters.length = 0;
}
