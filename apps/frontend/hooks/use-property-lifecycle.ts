'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api-client';
import type { GtmProperty, TaggingStyle, TaggingStyleSuggestion } from '../lib/types';

/**
 * Desconectar/reconectar una propiedad (Ajustes → Google Tag Manager,
 * pedido explícito: "así como me permite agregar, debe permitirme
 * eliminar"). Nunca borra nada del lado del backend — solo la saca/mete de
 * vuelta en `GET /api/properties` (ver src/gtm/routes.ts). Desconectar
 * revoca de verdad el acceso en GTM (mejor esfuerzo, ver `revokeFailures` —
 * src/gtm/client.ts `disconnectPropertyWithRevoke`), así que la mutación
 * nunca falla solo porque GTM no respondió: quien la llama es responsable de
 * avisar con un toast si `revokeFailures.length > 0`.
 */
export function useDisconnectProperty() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (propertyAlias: string) => api.post<{ property: GtmProperty; revokeFailures: string[] }>(`/properties/${propertyAlias}/disconnect`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['properties'] });
      queryClient.invalidateQueries({ queryKey: ['disconnected-properties'] });
    },
  });
}

export function useReconnectProperty() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (propertyAlias: string) => api.post(`/properties/${propertyAlias}/reconnect`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['properties'] });
      queryClient.invalidateQueries({ queryKey: ['disconnected-properties'] });
    },
  });
}

/**
 * Renombrar el alias de una propiedad — pedido explícito, desde el popup de
 * detalles ("una vez vinculado la propiedad ... se puede editar el nombre
 * del alias"). Funciona igual para una propiedad activa o desconectada, por
 * eso invalida las dos listas (src/gtm/property-rename.ts repuntea todas
 * las tablas relacionadas server-side).
 */
export function useRenameProperty() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { alias: string; newAlias: string }) =>
      api.post<GtmProperty>(`/properties/${input.alias}/rename`, { newAlias: input.newAlias }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['properties'] });
      queryClient.invalidateQueries({ queryKey: ['disconnected-properties'] });
    },
  });
}

/**
 * Editar el dominio del sitio — pedido explícito, desde el mismo popup de
 * detalles que el rename: "que también se vincule un dominio... y que esto
 * se pueda editar". A diferencia de renombrar (org-admin, repuntea ~9
 * tablas), es una config operativa de la propiedad en sí (`editor`+ del
 * lado del backend, ver gtm/routes.ts) — un UPDATE directo, sin cascada.
 */
export function useUpdatePropertyBaseUrl() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { alias: string; baseUrl: string }) =>
      api.post<GtmProperty>(`/properties/${input.alias}/base-url`, { baseUrl: input.baseUrl }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['properties'] });
    },
  });
}

/**
 * Editar la descripción libre de la propiedad ("Knowledge", pedido
 * explícito — ver ARCHITECTURE.md 12.6): qué tipo de sitio es, a qué se
 * dedica. Mismo patrón exacto que `useUpdatePropertyBaseUrl` — `editor`+ del
 * lado del backend, UPDATE directo sin cascada.
 */
export function useUpdatePropertyDescription() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { alias: string; description: string }) =>
      api.post<GtmProperty>(`/properties/${input.alias}/description`, { description: input.description }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['properties'] });
    },
  });
}

/**
 * Formas de etiquetar que admite la propiedad (`editor`+ en el backend). Al
 * cambiar, también cambia si hace falta el código de seguimiento, por eso se
 * invalida su estado además de la lista.
 */
export function useUpdatePropertyTaggingStyles() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { alias: string; styles: TaggingStyle[] }) =>
      api.post<GtmProperty>(`/properties/${encodeURIComponent(input.alias)}/tagging-styles`, { styles: input.styles }),
    onSuccess: (_property, input) => {
      queryClient.invalidateQueries({ queryKey: ['properties'] });
      queryClient.invalidateQueries({ queryKey: ['tracking-sdk-status', input.alias] });
      queryClient.invalidateQueries({ queryKey: ['tagging-style-suggestion', input.alias] });
    },
  });
}

/**
 * Cómo está etiquetado hoy el contenedor, según su versión publicada (solo
 * lectura, una llamada a Tag Manager). Se pide solo mientras se edita.
 */
export function useTaggingStyleSuggestion(propertyAlias: string | null) {
  return useQuery({
    queryKey: ['tagging-style-suggestion', propertyAlias],
    queryFn: () =>
      api.get<TaggingStyleSuggestion>(`/properties/${encodeURIComponent(propertyAlias ?? '')}/tagging-styles/suggestion`),
    enabled: propertyAlias !== null,
    staleTime: 5 * 60 * 1000,
    refetchOnWindowFocus: false,
  });
}

/**
 * "Verificar SDK" del popup de detalles (pedido explícito, tras un bug real
 * donde la instalación proactiva del SDK de tracking al conectar la
 * propiedad fallaba en silencio, sin ningún aviso — ver
 * gtm/tracking-sdk-install.ts). A diferencia de las otras mutaciones de este
 * archivo, la respuesta no es la propiedad actualizada sino uno de 4 estados
 * posibles (`InstallTrackingSdkResult`) — quien llama a esta mutation decide
 * el toast exacto por estado, nunca un genérico "listo"/"error".
 */
/**
 * `not-needed-hub` / `installed-on-hub`: la propiedad es un contenedor de
 * tracking y nunca lleva el SDK (ver src/gtm/tracking-sdk-hub.ts).
 */
export type TrackingSdkHubStatus =
  | { status: 'not-needed-hub' }
  | { status: 'installed-on-hub'; tagId: string }
  // Sin rol de constructor confirmado el SDK no se instala (ver src/gtm/container-roles.ts).
  | { status: 'not-managed' }
  | { status: 'role-not-confirmed' };

export type InstallTrackingSdkResult =
  | TrackingSdkHubStatus
  | { status: 'sdk-not-configured' }
  /** La propiedad no usa el código de seguimiento (solo etiquetas directas de Tag Manager). */
  | { status: 'not-needed' }
  | { status: 'already-installed'; tagId: string }
  | { status: 'installed-and-published'; tagId: string; containerVersionId: string }
  | { status: 'installed-not-published'; tagId: string };

export function useInstallTrackingSdk() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (propertyAlias: string) =>
      api.post<InstallTrackingSdkResult>(`/properties/${propertyAlias}/sdk-install`),
    onSuccess: (_result, propertyAlias) => {
      // Puede haber creado/publicado una versión real en GTM — mismas
      // invalidaciones que cualquier otra publicación (ver use-approval.ts).
      queryClient.invalidateQueries({ queryKey: ['diff', propertyAlias] });
      queryClient.invalidateQueries({ queryKey: ['pending-items', propertyAlias] });
      queryClient.invalidateQueries({ queryKey: ['publish-history', propertyAlias] });
      // Para que el badge "Instalado"/"No instalado" del popup se actualice
      // solo, sin tener que cerrarlo y reabrirlo (pedido explícito).
      queryClient.invalidateQueries({ queryKey: ['tracking-sdk-status', propertyAlias] });
    },
  });
}

export type TrackingSdkStatus =
  | TrackingSdkHubStatus
  | { status: 'sdk-not-configured' }
  | { status: 'not-needed' }
  | { status: 'not-installed' }
  | { status: 'installed' };

/**
 * Estado real del SDK, de SOLO LECTURA — pedido explícito, 2026-09-14: "si
 * está instalado en detalle de propiedad debería estar instalado, de lo
 * contrario debe salir NO instalado". `enabled` para pedirla solo cuando el
 * popup de una propiedad CONECTADA está abierto (nunca para una
 * desconectada, ahí no hay nada que verificar en GTM).
 *
 * También lo consume `SdkConnectionNotice` (app-shell, global) para el
 * aviso cada 5 min. `refetchInterval` es condicional: 5 min si falta
 * (lectura de DB, sin llamadas a GTM), 1 h si ya está instalado (cada
 * chequeo hace 1 llamada a GTM: `getLiveVersion`). `gcTime` 24 h para que
 * el último estado conocido sobreviva a un F5 / cierre del popup.
 *
 * `staleTime: Infinity` (no 60 s) es la clave para que abrir el popup NO
 * sincronice. El hook recibe `null` mientras el popup está cerrado, así que
 * la query pasa a `enabled: false`; al reabrir, React Query consulta de nuevo
 * por la rama `shouldFetchOptionally` (`queryObserver.ts`), que **ignora
 * `refetchOnMount`** y solo mira el `staleTime` — con 60 s, cada reapertura
 * después de un minuto disparaba una verificación real (el ícono giraba).
 * Dejándolo en `Infinity` el dato nunca "envejece" por reloj, y el refresco
 * queda exactamente donde se acordó: el `refetchInterval` (que es un timer
 * propio y NO depende del `staleTime`), el clic manual y las invalidaciones
 * explícitas tras instalar o verificar. La primera carga —sin dato— consulta
 * igual.
 */
export function useTrackingSdkStatus(propertyAlias: string | null) {
  return useQuery({
    queryKey: ['tracking-sdk-status', propertyAlias],
    queryFn: () => api.get<TrackingSdkStatus>(`/properties/${propertyAlias}/sdk-install`),
    enabled: propertyAlias !== null,
    staleTime: Infinity,
    refetchInterval: (query) =>
      query.state.data?.status === 'installed' || query.state.data?.status === 'not-needed' ? 60 * 60 * 1000 : 5 * 60 * 1000,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    gcTime: 24 * 60 * 60 * 1000,
  });
}

export interface DisconnectedProperty {
  alias: string;
  accountId: string;
  containerId: string;
  /** Días hasta el borrado real (pedido explícito: "si pasa más de 90 días sin reconectar se borra") — calculado server-side sobre `disconnectedAt`, ver src/gtm/property-cleanup.ts. */
  daysUntilDeletion: number;
}

/** Solo tiene sentido pedirla si eres owner/admin de organización (mismo gate que el backend, `requireOrgAdmin`) — se habilita desde el componente que ya sabe el rol. */
export function useDisconnectedProperties(enabled: boolean) {
  return useQuery({
    queryKey: ['disconnected-properties'],
    queryFn: () => api.get<DisconnectedProperty[]>('/properties/disconnected'),
    enabled,
  });
}
