import { normalizeEmail } from './account-rules';

const INVALID_LINK = 'El enlace de invitación no es válido.';

function validWorkerOrigin(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error(INVALID_LINK); }
  if (url.protocol !== 'https:' || !/^(?:[a-z0-9-]+\.)+workers\.dev$/i.test(url.hostname) || url.port || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error(INVALID_LINK);
  }
  return url.origin;
}

/** Arma el enlace para compartir. Quien lo interpreta es el proceso principal de escritorio. */
/** El correo viaja en el enlace para mostrarlo; lo secreto es el token. */
export function createSpaceInvitationLink(workerUrl: string, token: string, email?: string): string {
  const origin = validWorkerOrigin(workerUrl);
  if (!/^[a-f0-9]{64}$/i.test(token)) throw new Error(INVALID_LINK);
  const link = new URL('gtm-tracking-agent://invite');
  link.searchParams.set('space', origin);
  link.searchParams.set('token', token);
  if (email) link.searchParams.set('email', normalizeEmail(email));
  return link.toString();
}
