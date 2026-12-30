/**
 * Receptor temporal del retorno de Google: solo escucha en este equipo, en un puerto
 * libre, acepta un único `state` y se cierra al terminar o al vencer.
 */
import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { APP_NAME } from '../config/app.js';
import { AppError } from '../lib/errors.js';

const CALLBACK_PATH = '/google/callback';

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
const page = (message: string) =>
  `<!doctype html><html lang="es"><meta charset="utf-8"><title>${escapeHtml(APP_NAME)}</title><p>${escapeHtml(message)}</p></html>`;

function equal(a: string, b: string): boolean {
  const [left, right] = [Buffer.from(a), Buffer.from(b)];
  return left.length === right.length && timingSafeEqual(left, right);
}

export interface CallbackServer {
  redirectUrl: string;
  close(): void;
}

export async function openCallbackServer(options: {
  state: string;
  ttlMs: number;
  onCode: (code: string) => Promise<void>;
  /** Venció, o la persona rechazó el permiso. */
  onAbandoned: (error: AppError) => void;
}): Promise<CallbackServer> {
  let used = false;
  const server = createServer((request, response) => {
    const reply = (status: number, message: string) => {
      response.writeHead(status, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'none'",
        'Referrer-Policy': 'no-referrer',
        Connection: 'close',
      });
      response.end(page(message));
    };
    // Cualquier programa del equipo puede llamar aquí: una dirección inválida no debe tumbar el servidor.
    const target = `http://127.0.0.1${request.url ?? '/'}`;
    if (!URL.canParse(target)) return reply(404, 'Página no encontrada.');
    const url = new URL(target);
    const host = `127.0.0.1:${(server.address() as AddressInfo | null)?.port}`;
    if (request.method !== 'GET' || url.pathname !== CALLBACK_PATH || request.headers.host !== host)
      return reply(404, 'Página no encontrada.');
    if (used || !equal(url.searchParams.get('state') ?? '', options.state)) {
      return reply(400, 'Esta autorización no es válida o ya se usó. Vuelve a Claude y conecta de nuevo.');
    }
    used = true;
    const code = url.searchParams.get('code');
    if (!code || code.length > 4096) {
      reply(400, 'No se completó la conexión. Vuelve a Claude e inténtalo nuevamente.');
      close();
      options.onAbandoned(
        new AppError(
          'GTM_PERMISSION_DENIED',
          'No se dio el permiso en Google. Vuelve a conectar si quieres intentarlo otra vez.'
        )
      );
      return;
    }
    options
      .onCode(code)
      .then(
        () => reply(200, 'La conexión quedó lista. Ya puedes volver a Claude.'),
        (error: unknown) =>
          reply(
            400,
            error instanceof AppError
              ? error.message
              : 'No se pudo completar la conexión. Vuelve a Claude e inténtalo nuevamente.'
          )
      )
      .finally(close);
  });
  const timer = setTimeout(() => {
    close();
    options.onAbandoned(
      new AppError('VALIDATION_ERROR', 'La autorización venció. Vuelve a conectar tu cuenta de Google.')
    );
  }, options.ttlMs);
  timer.unref();
  function close(): void {
    clearTimeout(timer);
    server.close();
  }
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  server.unref();
  return { redirectUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}${CALLBACK_PATH}`, close };
}
