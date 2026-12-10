/**
 * Llamadas al backend. En la web la sesión viaja en la cookie; en escritorio el
 * backend local exige en cada solicitud el token local que firma el proceso principal.
 */
import { getBackendToken } from './desktop-identity';

export const isDesktopRuntime = (): boolean => typeof window !== 'undefined' && window.desktopBridge?.isDesktop === true;

async function desktopFetch(input: string, init?: RequestInit): Promise<Response> {
  const token = await getBackendToken();
  return fetch(input, {
    ...init,
    headers: {
      ...(init?.headers as Record<string, string> | undefined),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
  });
}

export function backendFetch(input: string, init?: RequestInit): Promise<Response> {
  if (!isDesktopRuntime()) return init === undefined ? fetch(input) : fetch(input, init);
  return desktopFetch(input, init);
}

/** Una descarga por enlace no lleva el token, así que en escritorio se baja y se guarda desde aquí. */
export async function downloadFile(fileUrl: string): Promise<void> {
  if (!isDesktopRuntime()) {
    window.open(fileUrl, '_blank');
    return;
  }
  const response = await backendFetch(fileUrl);
  if (!response.ok) throw new Error('No se pudo descargar el archivo.');
  const href = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = href;
  link.download = decodeURIComponent(fileUrl.split('?')[0].split('/').pop() ?? 'exportacion');
  link.click();
  URL.revokeObjectURL(href);
}
