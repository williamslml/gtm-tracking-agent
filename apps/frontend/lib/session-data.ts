import type { QueryClient } from '@tanstack/react-query';
import { clearFirstMessageDraft } from './chat-first-message-draft';
import { MONITORING_CHAT_KEY, clearStoredChatState } from './chat-storage';
import { setConversationOwner } from './chat-conversations';
import { setDemoMode } from './demo-mode';

/**
 * Lo consultado queda en memoria y en el navegador: al cerrar sesión se borra
 * todo lo que no está guardado por usuario. El borrador del primer mensaje y
 * el historial del chat de monitoreo usan una clave única por navegador, así
 * que sin esto la siguiente cuenta que entre en el mismo navegador los vería.
 */
export function clearSessionData(queryClient: QueryClient): void {
  queryClient.clear();
  window.localStorage.removeItem('gtm-agent-cache');
  clearFirstMessageDraft();
  clearStoredChatState(MONITORING_CHAT_KEY);
  // El historial de chats en memoria es de la cuenta que salió, y el sandbox es
  // de una sola cuenta: la siguiente que entre no debe heredar ninguno de los dos.
  setConversationOwner(null);
  setDemoMode(false);
}

/** Lo que identifica a la persona y sus espacios: no depende de cuál está activo. */
const IDENTITY_KEYS = new Set(['desktop-identity', 'desktop-session', 'desktop-spaces']);

/**
 * Al cambiar de organización o de espacio se descarta lo consultado, así las
 * pantallas muestran que están cargando y nunca datos del anterior. Las
 * consultas visibles se vuelven a pedir solas.
 */
export function resetScopedData(queryClient: QueryClient): Promise<void> {
  return queryClient.resetQueries({ predicate: (query) => !IDENTITY_KEYS.has(String(query.queryKey[0])) });
}
