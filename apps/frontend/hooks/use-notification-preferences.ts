'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api-client';
import { useCurrentUser } from './use-current-user';
import type { NotificationPreferences } from '../lib/types';

export function useNotificationPreferences() {
  const { userId } = useCurrentUser();
  return useQuery({
    queryKey: ['notification-preferences', userId],
    queryFn: () => api.get<NotificationPreferences>(`/users/${userId}/notification-preferences`),
    enabled: userId !== '',
  });
}

export function useSaveNotificationPreferences() {
  const { userId } = useCurrentUser();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: {
      email: string;
      secondaryEmail?: string;
      notifyApprovalReady: boolean;
      notifyPublished: boolean;
      notifyGa4Alerts: boolean;
      notifyValidationFailures: boolean;
    }) => api.put<NotificationPreferences>(`/users/${userId}/notification-preferences`, input),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['notification-preferences', userId] });
    },
  });
}
