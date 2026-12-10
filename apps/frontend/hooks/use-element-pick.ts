'use client';

import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api-client';

export interface ElementPickStatus {
  status: 'pending' | 'fulfilled';
  result: unknown;
}

/** Lo que dura una selección en el backend (`PICK_TTL_MS` de `browser/element-picks.ts`). */
export const PICK_WAIT_LIMIT_MS = 10 * 60 * 1000;

/**
 * Selección visual asistida (ver ARCHITECTURE.md, junto a QA manual) — el
 * "canal vivo" es un polling corto, no WebSockets/SSE: el proyecto no tiene
 * esa infraestructura, y como elegir en el sitio lleva varios segundos como
 * mínimo, 1.5s se siente igual de instantáneo. Se apaga solo apenas pasa a
 * `fulfilled`, si la consulta falla o cuando la selección ya venció: el
 * backend sigue respondiendo `pending` después de vencer, así que sin ese
 * límite el chat esperaba para siempre. `expired` avisa ese caso.
 */
export function useElementPickStatus(pickId: string | null) {
  const [expiredPickId, setExpiredPickId] = useState<string | null>(null);
  useEffect(() => {
    if (pickId === null) return;
    const timer = setTimeout(() => setExpiredPickId(pickId), PICK_WAIT_LIMIT_MS);
    return () => clearTimeout(timer);
  }, [pickId]);
  const expired = pickId !== null && expiredPickId === pickId;

  const query = useQuery({
    queryKey: ['element-pick', pickId],
    queryFn: () => api.get<ElementPickStatus>(`/element-picks/${pickId}`),
    enabled: pickId !== null && !expired,
    refetchInterval: (current) =>
      current.state.data?.status === 'fulfilled' || current.state.status === 'error' ? false : 1500,
  });
  return { data: query.data, isError: query.isError, expired };
}
