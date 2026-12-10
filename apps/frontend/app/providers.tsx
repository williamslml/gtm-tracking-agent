'use client';

import { useState } from 'react';
import { QueryClient, type Query } from '@tanstack/react-query';
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client';
import { createSyncStoragePersister } from '@tanstack/query-sync-storage-persister';
import { Toaster } from '../components/ui/sonner';
import { ApiError } from '../lib/api-client';

/**
 * Bug real encontrado en auditoría (2026-09-15): sin este `retry`, el
 * QueryClient usaba el default de TanStack Query — reintenta 3 veces
 * (backoff ~1s/2s/4s) hasta con un 4xx del backend (ej. "la propiedad
 * todavía no tiene un workspace activo", VALIDATION_ERROR), que NUNCA va a
 * tener éxito en un reintento. Resultado visible: pantallas como Pendientes
 * quedaban con el skeleton de carga ~7s antes de mostrar el error real, sin
 * ninguna señal de que algo estaba mal. Un 4xx es un error del pedido, no
 * transitorio — nunca vale la pena reintentarlo; solo los errores de red o
 * 5xx (falla real del servidor) sí.
 */
export function shouldRetryQuery(failureCount: number, error: unknown): boolean {
  // Defensa en profundidad: una cuota agotada nunca se recupera con varios
  // requests inmediatos. El backend actual la expone como 429, pero mirar el
  // código evita volver a crear la tormenta si un proxy altera el status.
  if (error instanceof ApiError && error.code.endsWith('_QUOTA_EXCEEDED')) return false;
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) return false;
  // El sandbox responde siempre igual: reintentar solo demora el error.
  if (error instanceof ApiError && error.code === 'DEMO_MODE_ERROR') return false;
  return failureCount < 3;
}

/** Claves que persistimos a localStorage. Solo incluimos las que alimentan
 *  el pill / aviso global y el panel de Plataformas — NO la configuración
 *  del modelo, el catálogo, ni ningún otro dato que pueda contener API
 *  keys, credenciales o información sensible. */
const PERSISTED_KEYS = ['tracking-sdk-status', 'platform-consents', 'platform-status'];

function shouldDehydrateQuery({ queryKey }: { queryKey: Query['queryKey'] }): boolean {
  const root = queryKey[0];
  return typeof root === 'string' && PERSISTED_KEYS.includes(root);
}

/** Un QueryClient por sesión de navegador, no por render (ver docs de TanStack Query para App Router).
 *  La caché se persiste a localStorage para que el "último sincronizado"
 *  sobreviva a un F5 / pestaña nueva (pedido explícito del usuario). */
export function Providers({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: shouldRetryQuery } } })
  );

  const [persister] = useState(() =>
    createSyncStoragePersister({
      storage: typeof window !== 'undefined' ? window.localStorage : undefined,
      key: 'gtm-agent-cache',
      throttleTime: 30 * 1000,
    })
  );

  return (
    <PersistQueryClientProvider
      client={queryClient}
      persistOptions={{
        persister,
        maxAge: 24 * 60 * 60 * 1000,
        dehydrateOptions: { shouldDehydrateQuery },
      }}
    >
      {children}
      {/* Abajo a la derecha como siempre, pero por ENCIMA de los botones
          flotantes (Ejecutar, Acciones, Agregar, chat de Monitoreo) y, en
          mobile, del composer del chat: con el margen por defecto los tapaba.
          Arriba al centro tapaba el título de cada pantalla. */}
      <Toaster offset={{ bottom: 104, right: 24 }} mobileOffset={{ bottom: 96, left: 12, right: 12 }} />

    </PersistQueryClientProvider>
  );
}
