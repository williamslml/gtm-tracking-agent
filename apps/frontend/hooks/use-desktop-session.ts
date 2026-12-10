'use client';

/** En escritorio, el usuario y su organización los entrega el backend local. */
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api-client';
import { useDesktopIdentity } from './use-desktop-identity';

export interface DesktopSession {
  userId: string;
  email: string;
  activeOrganizationId: string | null;
  organizations: Array<{ id: string; name: string; slug: string; role: string }>;
}

export function useDesktopSession() {
  const { account, isLoading } = useDesktopIdentity();
  const query = useQuery({
    queryKey: ['desktop-session', account?.id],
    queryFn: () => api.get<DesktopSession>('/desktop/session'),
    enabled: !!account,
    staleTime: 60_000,
  });
  return { account, session: query.data, isPending: isLoading || (!!account && query.isPending) };
}
