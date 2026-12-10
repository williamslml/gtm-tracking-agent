'use client';

import { RefreshCw } from 'lucide-react';
import { cn } from '../lib/utils';
import { usePlatformConsents } from '../hooks/use-platform-consents';

/**
 * Resumen de **Plataformas** para el detalle de la propiedad.
 *
 * Pedido explícito del usuario (2026-09-17): este pill y el del SDK tienen
 * que verse EXACTAMENTE igual — texto en color de texto normal (nunca verde
 * ni rojo), hover subrayado, centrado, misma tipografía y mismo alto. El
 * único color es el punto de estado (verde con al menos una conexión activa,
 * rojo sin ninguna). Al hacer clic en el nombre se abre el popup de
 * Plataformas; el ícono de la derecha sincroniza (gira mientras refresca).
 *
 * Usa el hook compartido `usePlatformConsents` (react-query, caché 24 h,
 * refetchInterval 1 h): si ya se consultó antes se muestra el último valor
 * al instante, sin estado de carga.
 */
interface PartnersSummaryProps {
  propertyAlias: string;
  onOpenPartners?: () => void;
}

/** Mismo alto, ancho, borde y tipografía que el pill del SDK. */
const PILL_CLASS =
  'inline-flex h-8 min-w-32 items-center justify-center gap-1.5 whitespace-nowrap rounded-full border border-border px-3 text-xs font-semibold text-foreground';
const LABEL_CLASS = 'underline-offset-4 hover:underline focus-visible:underline';
const SYNC_CLASS =
  'rounded-full p-0.5 text-foreground/70 hover:text-foreground disabled:opacity-50';

export function PartnersSummary({ propertyAlias, onOpenPartners }: PartnersSummaryProps) {
  const { data, isFetching, refetch } = usePlatformConsents(propertyAlias);

  const count = (data?.consents ?? []).filter((consent) => consent.revokedAt === null).length;

  // Mientras no haya dato (primera carga, o la consulta falló) el pill queda
  // neutro: pintarlo rojo afirmaría "no hay ninguna conexión", que es
  // justamente lo que no sabemos todavía.
  if (data === undefined) {
    return (
      <span className={cn(PILL_CLASS, 'text-muted-foreground')}>
        <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-muted-foreground" aria-hidden="true" />
        Plataformas
      </span>
    );
  }

  return (
    <span className={PILL_CLASS}>
      <span
        className={cn('h-1.5 w-1.5 shrink-0 rounded-full', count > 0 ? 'bg-success' : 'bg-destructive')}
        aria-hidden="true"
      />
      <button type="button" onClick={onOpenPartners} className={LABEL_CLASS}>
        Plataformas
      </button>
      <button
        type="button"
        onClick={() => void refetch()}
        disabled={isFetching}
        aria-label="Sincronizar las plataformas"
        className={SYNC_CLASS}
      >
        <RefreshCw className={cn('h-3.5 w-3.5', isFetching && 'animate-spin')} aria-hidden="true" />
      </button>
    </span>
  );
}

