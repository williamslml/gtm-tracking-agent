'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { clearSessionData } from '../lib/session-data';
import { useDesktopIdentity } from '../hooks/use-desktop-identity';
import { Skeleton } from './ui/skeleton';
import { isOnboardingPending } from '../lib/desktop-onboarding';
import { DesktopAccountNotices } from './desktop-account-notices';

/** Sin nombre o con pasos pendientes, la cuenta termina su perfil antes de entrar. */
const needsProfile = (account: { id: string; displayName: string | null }) => !account.displayName || isOnboardingPending(account.id);

export function DesktopGuard({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { account, isLoading } = useDesktopIdentity();

  useEffect(() => {
    if (isLoading) return;
    if (!account) {
      // Sesión cerrada fuera del menú: lo guardado no pasa a la siguiente cuenta.
      clearSessionData(queryClient);
      router.replace('/login');
    } else if (needsProfile(account)) router.replace('/complete-profile');
  }, [isLoading, account, router, queryClient]);

  if (isLoading || !account || needsProfile(account)) return <div className="flex min-h-screen items-center justify-center bg-background p-6"><Skeleton className="h-80 w-full max-w-4xl" /></div>;
  // Avisos de la cuenta tras entrar (contraseña cambiada en un espacio, espacios con la anterior).
  return <>{children}<DesktopAccountNotices /></>;
}
