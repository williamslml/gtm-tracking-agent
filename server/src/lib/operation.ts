/** Progreso y cancelación de las operaciones largas. */
export interface Operation {
  signal?: AbortSignal;
  progress?: (done: number, total: number, message: string) => void;
}

export function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(done, ms);
    function abort() {
      clearTimeout(timer);
      reject(signal!.reason);
    }
    function done() {
      signal?.removeEventListener('abort', abort);
      resolve();
    }
    signal?.addEventListener('abort', abort, { once: true });
  });
}
