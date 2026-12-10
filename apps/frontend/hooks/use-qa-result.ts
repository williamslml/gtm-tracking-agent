'use client';

import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api-client';
import type { QaResult } from '../lib/types';

export function useQaResult(pendingItemId: string | null) {
  return useQuery({
    queryKey: ['qa-result', pendingItemId],
    queryFn: () => api.get<QaResult>(`/pending-items/${pendingItemId}/qa-result`),
    enabled: pendingItemId !== null,
    // Lectura simple con botón "Reintentar" en el diálogo: un fallo debe ver el
    // error de inmediato, no alargar el skeleton con los 3 reintentos por
    // defecto de QueryClient (ver app/providers.tsx).
    retry: false,
  });
}
