'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { authClient } from '../lib/auth-client';
import { clearSessionData } from '../lib/session-data';
import { Skeleton } from './ui/skeleton';

/**
 * Redirige a /login si no hay sesión — la verificación real (la que importa)
 * la hace el backend en cada request, esto es solo UX. Mientras se resuelve
 * la sesión se muestra un placeholder en vez de una pantalla en blanco — es
 * lo primero que ve cualquiera en cada carga de la app, un flash blanco ahí
 * se siente como que algo se rompió.
 */
export function AuthGuard({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { data, isPending } = authClient.useSession();

  useEffect(() => {
    if (!isPending && !data) {
      // Sesión vencida sin cerrar sesión: lo guardado era de esa cuenta y la
      // siguiente que entre no debe verlo.
      clearSessionData(queryClient);
      router.replace('/login');
    }
  }, [isPending, data, router, queryClient]);

  if (isPending || !data) {
    return (
      <div className="flex h-screen">
        <div className="hidden w-64 shrink-0 flex-col gap-2 border-r border-border p-4 md:flex">
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
        </div>
        <div className="flex flex-1 flex-col">
          <div className="border-b border-border p-4">
            <Skeleton className="h-6 w-32" />
          </div>
        </div>
      </div>
    );
  }
  return <>{children}</>;
}
