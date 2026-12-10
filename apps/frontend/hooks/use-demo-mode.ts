'use client';

import { useSyncExternalStore } from 'react';
import { useCurrentUser } from './use-current-user';
import { DEMO_MODE_ALLOWED_EMAIL, isDemoModeEnabled, setDemoMode, subscribeDemoMode } from '../lib/demo-mode';

/** `canUseDemoMode` es solo una conveniencia de UI (ocultar el switch) — la garantía real de "nunca toca el backend real" vive en el interceptor de lib/api-client.ts, no acá. */
export function useDemoMode() {
  const { email } = useCurrentUser();
  const isDemoMode = useSyncExternalStore(subscribeDemoMode, isDemoModeEnabled, () => false);
  const canUseDemoMode = email === DEMO_MODE_ALLOWED_EMAIL;

  return { isDemoMode, setDemoMode, canUseDemoMode };
}
