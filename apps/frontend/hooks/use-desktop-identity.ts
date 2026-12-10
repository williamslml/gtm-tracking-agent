'use client';

/** Cuenta con la sesión iniciada en la app de escritorio, según el proceso principal. */
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getIdentitySession } from '../lib/desktop-identity';
import { normalizeEmail } from '../lib/account-rules';

export const DESKTOP_IDENTITY_KEY = ['desktop-identity'] as const;

export interface DesktopAccount {
  email: string;
  displayName: string | null;
  /** Identifica a la cuenta en lo guardado en este equipo (espacio elegido, pasos pendientes). */
  id: string;
}

export function useDesktopIdentity() {
  const query = useQuery({
    queryKey: DESKTOP_IDENTITY_KEY,
    queryFn: getIdentitySession,
    enabled: typeof window !== 'undefined' && !!window.desktopBridge,
    staleTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const raw = query.data?.account ?? null;
  const email = raw?.email ?? '';
  const displayName = raw?.displayName || null;
  const account = useMemo<DesktopAccount | null>(
    () => (email ? { email, displayName, id: normalizeEmail(email) } : null),
    [email, displayName],
  );
  return {
    account,
    unlocked: query.data?.unlocked ?? false,
    // Si no se pudo leer la sesión se trata como cerrada: la pantalla de acceso permite volver a entrar.
    isLoading: query.isPending && query.fetchStatus !== 'idle',
    isError: query.isError,
    refresh: query.refetch,
  };
}
