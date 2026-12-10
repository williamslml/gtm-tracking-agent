'use client';

import { authClient } from '../lib/auth-client';
import { isDesktopRuntime } from '../lib/backend-fetch';
import { isDemoModeEnabled } from '../lib/demo-mode';
import { useDesktopSession } from './use-desktop-session';

/** Identidad real de sesión (reemplaza lib/current-user.ts, ver su comentario histórico). `username` viene tipado por el plugin `usernameClient()` (ver lib/auth-client.ts). */
function useWebCurrentUser() {
  const { data, isPending } = authClient.useSession();
  return {
    userId: data?.user.id ?? '',
    email: data?.user.email ?? '',
    name: data?.user.name ?? '',
    username: data?.user.username ?? '',
    isPending,
  };
}

function useDesktopCurrentUser() {
  const { account, session, isPending } = useDesktopSession();
  return {
    // El sandbox no tiene backend: sin un id de ejemplo, sus rutas por usuario fallan.
    userId: session?.userId ?? (isDemoModeEnabled() ? 'demo-user' : ''),
    email: session?.email ?? account?.email ?? '',
    name: account?.displayName ?? '',
    username: '',
    isPending,
  };
}

export function useCurrentUser() {
  // El entorno no cambia durante la vida de la página, así que el orden de hooks es estable.
  const useRuntimeUser = isDesktopRuntime() ? useDesktopCurrentUser : useWebCurrentUser;
  return useRuntimeUser();
}
