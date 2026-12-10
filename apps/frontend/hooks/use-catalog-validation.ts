'use client';

/**
 * Validación en vivo del Catálogo: «Volver a validar», «Corregir», frecuencia
 * y aviso de eventos fallidos. Ver API.md, «Validación en vivo del Catálogo».
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { api } from '../lib/api-client';
import { saveChatHandoff } from '../lib/chat-handoff';
import { startNewConversation } from '../lib/chat-conversations';
import type { CatalogHealthSummary, CatalogValidationResult } from '../lib/types';

/** Mientras haya algo en cola, el Catálogo se refresca solo para mostrar el resultado. */
export const VALIDATION_POLL_MS = 5000;

function groupByProperty(events: ReadonlyArray<{ id: string; propertyAlias: string }>): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const event of events) groups.set(event.propertyAlias, [...(groups.get(event.propertyAlias) ?? []), event.id]);
  return groups;
}

/** Encola la validación; acepta eventos de varias propiedades (una llamada por propiedad). */
export function useValidateEvents() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (events: ReadonlyArray<{ id: string; propertyAlias: string }>) => {
      const results = await Promise.all(
        [...groupByProperty(events)].map(([alias, ids]) =>
          api.post<{ queued: number; alreadyQueued: number; skipped: number }>(`/properties/${encodeURIComponent(alias)}/catalog/validations`, { ids })
        )
      );
      return results.reduce(
        (total, result) => ({ queued: total.queued + result.queued, alreadyQueued: total.alreadyQueued + result.alreadyQueued }),
        { queued: 0, alreadyQueued: 0 }
      );
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['catalog'] });
      void queryClient.invalidateQueries({ queryKey: ['catalog-health-summary'] });
    },
  });
}

/**
 * «Corregir»: el backend marca los eventos como «Pendiente» y devuelve el
 * mensaje con todo el contexto; acá se abre una conversación nueva en el chat
 * con esa propiedad y el chat lo envía al cargar.
 */
export function useCorrectEvents() {
  const queryClient = useQueryClient();
  const router = useRouter();
  return useMutation({
    mutationFn: ({ propertyAlias, ids }: { propertyAlias: string; ids: string[] }) =>
      api.post<{ propertyAlias: string; ids: string[]; message: string }>(
        `/properties/${encodeURIComponent(propertyAlias)}/catalog/corrections`,
        { ids }
      ),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ['catalog'] });
      void queryClient.invalidateQueries({ queryKey: ['catalog-health-summary'] });
      saveChatHandoff({ text: result.message, propertyAlias: result.propertyAlias });
      startNewConversation();
      router.push(`/?properties=${encodeURIComponent(result.propertyAlias)}`);
    },
  });
}

export function useDiscardCorrection(propertyAlias: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete<void>(`/properties/${encodeURIComponent(propertyAlias)}/catalog/${id}/correction`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['catalog'] });
      void queryClient.invalidateQueries({ queryKey: ['catalog-health-summary'] });
    },
  });
}

export function useValidationHistory(propertyAlias: string | null, id: string | null) {
  return useQuery({
    queryKey: ['catalog-validations', propertyAlias, id],
    queryFn: () => api.get<CatalogValidationResult[]>(`/properties/${encodeURIComponent(propertyAlias!)}/catalog/${id}/validations`),
    enabled: Boolean(propertyAlias && id),
  });
}

export function useEventFrequency(propertyAlias: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, frequencyHours }: { id: string; frequencyHours: number | null }) =>
      api.put<{ frequencyHours: number | null }>(`/properties/${encodeURIComponent(propertyAlias)}/catalog/${id}/validation-frequency`, {
        frequencyHours,
      }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['catalog'] }),
  });
}

export function usePropertyValidationSettings(propertyAlias: string | null) {
  return useQuery({
    queryKey: ['validation-settings', propertyAlias],
    queryFn: () =>
      api.get<{ frequencyHours: number; options: number[] }>(`/properties/${encodeURIComponent(propertyAlias!)}/validation-settings`),
    enabled: Boolean(propertyAlias),
  });
}

export function useUpdatePropertyValidationSettings(propertyAlias: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (frequencyHours: number) =>
      api.put<{ frequencyHours: number; options: number[] }>(`/properties/${encodeURIComponent(propertyAlias)}/validation-settings`, {
        frequencyHours,
      }),
    onSuccess: (result) => {
      queryClient.setQueryData(['validation-settings', propertyAlias], result);
      void queryClient.invalidateQueries({ queryKey: ['catalog'] });
    },
  });
}

/** Aviso dentro de la app: eventos «Fallido» de las propiedades accesibles. */
export function useCatalogHealthSummary() {
  return useQuery({
    queryKey: ['catalog-health-summary'],
    queryFn: () => api.get<CatalogHealthSummary>('/catalog/health-summary'),
    staleTime: 60 * 1000,
    refetchInterval: 60 * 1000,
    refetchIntervalInBackground: false,
  });
}
