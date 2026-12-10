'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api-client';

export interface KnowledgeEntry {
  id: string;
  name: string;
  description: string;
}

// Nunca tipos de programación (string/number/boolean) — el usuario final no
// es developer, esto describe cómo lo espera la plataforma de tracking
// (GA4/GTM). Ver apps/backend/src/gtm/knowledge.ts.
export type ParameterType = 'text' | 'number' | 'currency' | 'date' | 'product_list';

// Sembrado por defecto al crear la organización (ver
// gtm/knowledge-seed.ts en el backend): 'ecommerce' (los 15 eventos GA4 de
// esa sección) ni se editan ni se borran; 'standard' (los 13 GA4 no-ecommerce)
// se editan, no se borran; 'custom' (el resto del seed y cualquier evento
// creado después) libre, como cualquier evento de Knowledge antes de esto.
export type KnowledgeEventProtectionLevel = 'ecommerce' | 'standard' | 'custom';

export interface KnowledgeEventSummary extends KnowledgeEntry {
  protectionLevel: KnowledgeEventProtectionLevel;
}

// Exclusivo de parámetros — los eventos no tienen "tipo". `protectedForEcommerce`:
// true si el parámetro es OBLIGATORIO (no opcional) en al menos un evento
// 'ecommerce' — ahí queda de solo lectura completo (ver knowledge.ts,
// isProtectedForEcommerce). Nunca una lista de nombres fija: sale de la
// opcionalidad real de cada asociación, sembrada por defecto (ver gtm/knowledge-seed.ts).
export interface KnowledgeParameterEntry extends KnowledgeEntry {
  type: ParameterType | null;
  protectedForEcommerce: boolean;
}

// Embebido dentro de cada evento — agrega `isOptional`, propio de ESE par
// evento-parámetro (nunca del parámetro en general: ej. `value` es opcional
// en generate_lead pero no en purchase).
export interface KnowledgeEventParameterEntry extends KnowledgeParameterEntry {
  isOptional: boolean;
}

// Cada evento trae embebido el subconjunto de la lista GLOBAL de
// parámetros que le corresponde (pedido explícito: "un evento elige cuáles
// parámetros globales lleva", nunca parámetros propios sin compartir).
export interface KnowledgeEventEntry extends KnowledgeEventSummary {
  parameters: KnowledgeEventParameterEntry[];
}

export interface Knowledge {
  events: KnowledgeEventEntry[];
  // Lista plana COMPLETA — el picker del popup de cada evento la necesita
  // entera (no solo la ya asociada a ese evento) para poder asociar/editar/
  // borrar cualquier parámetro global desde cualquier evento.
  parameters: KnowledgeParameterEntry[];
}

export interface KnowledgeEventInput {
  name: string;
  description: string;
}

export interface KnowledgeParameterInput {
  name: string;
  description: string;
  type: ParameterType | null;
}

const QUERY_KEY = ['knowledge'];

/** "Knowledge" — vocabulario global de eventos/parámetros de la organización, ver src/gtm/knowledge.ts. Edición exclusiva desde acá (nunca una tool del chat). */
export function useKnowledge() {
  return useQuery({
    queryKey: QUERY_KEY,
    queryFn: () => api.get<Knowledge>('/organizations/active/knowledge'),
  });
}

function useInvalidateKnowledge() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: QUERY_KEY });
}

export function useCreateKnowledgeEvent() {
  const invalidate = useInvalidateKnowledge();
  return useMutation({
    mutationFn: (input: KnowledgeEventInput) =>
      api.post<KnowledgeEventSummary>('/organizations/active/knowledge/events', input),
    onSuccess: invalidate,
  });
}

export function useUpdateKnowledgeEvent() {
  const invalidate = useInvalidateKnowledge();
  return useMutation({
    mutationFn: ({ id, ...input }: KnowledgeEventInput & { id: string }) =>
      api.put<KnowledgeEventSummary>(`/organizations/active/knowledge/events/${id}`, input),
    onSuccess: invalidate,
  });
}

export function useDeleteKnowledgeEvent() {
  const invalidate = useInvalidateKnowledge();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/organizations/active/knowledge/events/${id}`),
    onSuccess: invalidate,
  });
}

export function useCreateKnowledgeParameter() {
  const invalidate = useInvalidateKnowledge();
  return useMutation({
    mutationFn: (input: KnowledgeParameterInput) =>
      api.post<KnowledgeParameterEntry>('/organizations/active/knowledge/parameters', input),
    onSuccess: invalidate,
  });
}

export function useUpdateKnowledgeParameter() {
  const invalidate = useInvalidateKnowledge();
  return useMutation({
    mutationFn: ({ id, ...input }: KnowledgeParameterInput & { id: string }) =>
      api.put<KnowledgeParameterEntry>(`/organizations/active/knowledge/parameters/${id}`, input),
    onSuccess: invalidate,
  });
}

export function useDeleteKnowledgeParameter() {
  const invalidate = useInvalidateKnowledge();
  return useMutation({
    mutationFn: (id: string) => api.delete(`/organizations/active/knowledge/parameters/${id}`),
    onSuccess: invalidate,
  });
}

/** Asocia un parámetro GLOBAL a un evento — ver `addEventParameter` (gtm/knowledge.ts). `isOptional` default false (obligatorio) si no se pasa. */
export function useAddEventParameter() {
  const invalidate = useInvalidateKnowledge();
  return useMutation({
    mutationFn: ({ eventId, parameterId, isOptional }: { eventId: string; parameterId: string; isOptional?: boolean }) =>
      api.post(`/organizations/active/knowledge/events/${eventId}/parameters`, { parameterId, isOptional }),
    onSuccess: invalidate,
  });
}

/** Cambia si un parámetro YA asociado es opcional para ese evento, sin desasociar/reasociar — ver `setEventParameterOptional` (gtm/knowledge.ts). */
export function useSetEventParameterOptional() {
  const invalidate = useInvalidateKnowledge();
  return useMutation({
    mutationFn: ({ eventId, parameterId, isOptional }: { eventId: string; parameterId: string; isOptional: boolean }) =>
      api.put(`/organizations/active/knowledge/events/${eventId}/parameters/${parameterId}`, { isOptional }),
    onSuccess: invalidate,
  });
}

/** Desasocia un parámetro de un evento — nunca borra el parámetro en sí. */
export function useRemoveEventParameter() {
  const invalidate = useInvalidateKnowledge();
  return useMutation({
    mutationFn: ({ eventId, parameterId }: { eventId: string; parameterId: string }) =>
      api.delete(`/organizations/active/knowledge/events/${eventId}/parameters/${parameterId}`),
    onSuccess: invalidate,
  });
}
