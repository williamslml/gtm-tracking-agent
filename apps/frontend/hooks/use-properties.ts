'use client';

import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api-client';
import type { GtmProperty } from '../lib/types';

export function useProperties() {
  return useQuery({ queryKey: ['properties'], queryFn: () => api.get<GtmProperty[]>('/properties') });
}
