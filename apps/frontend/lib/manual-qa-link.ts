import { api } from './api-client';
import { registerQaSigningKey } from './qa-signing-key';

/**
 * Link de QA manual FIRMADO (ARCHITECTURE.md 7.7/7.8).
 *
 * Antes el link se armaba acá mismo, en el navegador: el `eventConfig` viajaba
 * en base64 dentro de `?tracker_qa=` sin ninguna firma, así que cualquiera que
 * armara ese base64 a mano podía inyectar eventos arbitrarios en el dataLayer
 * del sitio real de un cliente (un `purchase` fabricado, por ejemplo). Ahora
 * el payload lo firma el backend (`browser/qa-links.ts`, HMAC con
 * `QA_LINK_SECRET`) y `tracker-qa.js` lo valida contra el backend ANTES de
 * registrar nada — la verificación no puede vivir en el SDK porque es
 * JavaScript público y cualquier clave embebida ahí sería legible.
 *
 * El vencimiento del link es de 10 minutos, así que se pide al abrir el
 * diálogo (no al hacer clic): el clic tiene que abrir la pestaña de forma
 * SÍNCRONA o el navegador lo trata como popup y lo bloquea.
 */
export interface ManualQaLinkRequest {
  propertyAlias: string;
  baseUrl: string;
  expectedEvent: string;
  eventConfig: Record<string, unknown>;
}

export async function requestManualQaLink(input: ManualQaLinkRequest): Promise<string> {
  // En escritorio el Worker del espacio verifica el enlace con la clave pública de este equipo. Si no se pudo
  // registrar, el enlace igual se arma: el SDK lo rechaza y no registra nada.
  await registerQaSigningKey();
  const { link } = await api.post<{ link: string; expiresAt: string }>('/qa-links', input);
  return link;
}
