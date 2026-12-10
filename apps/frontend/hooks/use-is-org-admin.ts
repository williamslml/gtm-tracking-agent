'use client';

/** Si la persona administra el espacio: la sesión web o la local del escritorio. */
import { authClient } from '../lib/auth-client';
import { isDesktopRuntime } from '../lib/backend-fetch';
import { useDesktopSession } from './use-desktop-session';

const isAdminRole = (role: string | undefined) => role === 'owner' || role === 'admin';

function useWebAdmin(): boolean {
  const { data } = authClient.useActiveMemberRole();
  return isAdminRole(data?.role);
}

function useDesktopAdmin(): boolean {
  const { session } = useDesktopSession();
  return isAdminRole(session?.organizations?.find((item) => item.id === session.activeOrganizationId)?.role);
}

export function useIsOrgAdmin(): boolean {
  // El entorno no cambia durante la vida de la página, así que el orden de hooks es estable.
  const useRuntimeAdmin = isDesktopRuntime() ? useDesktopAdmin : useWebAdmin;
  return useRuntimeAdmin();
}
