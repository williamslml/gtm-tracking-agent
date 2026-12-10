import * as React from 'react';
import { cn } from '../lib/utils';
import { Skeleton } from './ui/skeleton';

/**
 * Primitivas de layout compartidas por todas las pantallas navegables
 * (Pendientes, Aprobación, Catálogo, Knowledge, Monitoreo, Historial, Ajustes,
 * Mi cuenta). La referencia visual es Ajustes: título grande con descripción
 * debajo, márgenes generosos y contenido en tarjetas. Antes cada panel armaba
 * su propio encabezado (`text-lg` en unas, `text-3xl` en otras) y su propio
 * padding, así que al cambiar de pantalla el título "saltaba" de tamaño y de
 * posición.
 *
 * Reglas:
 * - Una sola `<h1>` por pantalla, siempre dentro de `PageHeader`.
 * - Los filtros y selectores van en `PageToolbar`, debajo del encabezado,
 *   nunca apretados al lado del título.
 * - Las secciones internas usan `PageSection` (h2), nunca otra h1.
 */

const WIDTH_CLASS = {
  /** Tablas y paneles densos (Pendientes, Aprobación, Catálogo, Monitoreo). */
  wide: 'max-w-[1400px]',
  /** Formularios y configuración (Ajustes, Mi cuenta). */
  default: 'max-w-6xl',
  /** Listas de lectura (Historial, Knowledge). */
  narrow: 'max-w-5xl',
} as const;

export type PageWidth = keyof typeof WIDTH_CLASS;

export function PageContainer({
  id,
  testId,
  width = 'wide',
  className,
  children,
  'aria-labelledby': ariaLabelledBy,
}: {
  id?: string;
  testId?: string;
  width?: PageWidth;
  className?: string;
  children: React.ReactNode;
  'aria-labelledby'?: string;
}) {
  return (
    <section
      id={id}
      data-testid={testId}
      aria-labelledby={ariaLabelledBy}
      className="flex flex-1 flex-col px-4 pb-24 pt-6 sm:px-6 md:px-10 md:pt-10"
    >
      <div className={cn('mx-auto flex w-full flex-1 flex-col gap-6', WIDTH_CLASS[width], className)}>{children}</div>
    </section>
  );
}

export function PageHeader({
  title,
  description,
  actions,
  meta,
  titleId,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  /** Acción principal de la pantalla (y secundarias), alineadas a la derecha en desktop. */
  actions?: React.ReactNode;
  /** Información de contexto corta junto al título (ej. un badge de estado). */
  meta?: React.ReactNode;
  titleId?: string;
}) {
  return (
    <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="flex min-w-0 flex-col gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <h1 id={titleId} className="text-2xl font-bold tracking-tight text-foreground md:text-3xl">
            {title}
          </h1>
          {meta}
        </div>
        {description && <p className="max-w-3xl text-sm leading-relaxed text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

/**
 * Fila de filtros/selectores de la pantalla. `start` agrupa los selectores de
 * contexto (propiedad, workspace, rango), `end` los filtros rápidos o las
 * acciones secundarias. En pantallas angostas se apilan en vez de desbordar.
 */
export function PageToolbar({
  start,
  end,
  className,
  label = 'Filtros',
}: {
  start?: React.ReactNode;
  end?: React.ReactNode;
  className?: string;
  label?: string;
}) {
  if (!start && !end) return null;
  return (
    <div
      role="toolbar"
      aria-label={label}
      className={cn('flex flex-col gap-3 empty:hidden lg:flex-row lg:items-center lg:justify-between', className)}
    >
      {/* `empty:hidden`: los selectores se ocultan solos cuando hay una sola opción (ver ActivePropertySwitcher); sin esto quedaba un hueco. */}
      {start && <div className="flex min-w-0 flex-wrap items-center gap-2 empty:hidden">{start}</div>}
      {end && <div className="flex min-w-0 flex-wrap items-center gap-2 empty:hidden lg:ml-auto lg:justify-end">{end}</div>}
    </div>
  );
}

/** Sección interna de una pantalla: micro-título + contenido. */
export function PageSection({
  title,
  description,
  actions,
  children,
  className,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={cn('flex flex-col gap-3', className)}>
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div className="flex flex-col gap-1">
          <h2 className="text-base font-semibold text-foreground">{title}</h2>
          {description && <p className="text-sm text-muted-foreground">{description}</p>}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}

/** Aviso de contexto bajo el encabezado (ej. "vista de solo lectura"). Informativo, no de error. */
export function PageNotice({ children, tone = 'info', className }: { children: React.ReactNode; tone?: 'info' | 'danger'; className?: string }) {
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={cn(
        'rounded-lg border px-4 py-3 text-sm',
        tone === 'danger'
          ? 'border-destructive/40 bg-destructive/5 text-destructive'
          : 'border-border bg-muted/50 text-muted-foreground',
        className
      )}
    >
      {children}
    </div>
  );
}

/** Esqueleto de carga de una pantalla completa: misma geometría que `PageHeader` + contenido, para que nada salte al terminar de cargar. */
export function PageSkeleton({ rows = 3, width = 'wide' }: { rows?: number; width?: PageWidth }) {
  return (
    <PageContainer width={width}>
      <div className="flex flex-col gap-3" aria-busy="true" aria-live="polite">
        <span className="sr-only">Cargando…</span>
        <Skeleton className="h-8 w-56" />
        <Skeleton className="h-4 w-96 max-w-full" />
      </div>
      <div className="flex flex-col gap-2">
        {Array.from({ length: rows }, (_, index) => (
          <Skeleton key={index} className="h-14 w-full" />
        ))}
      </div>
    </PageContainer>
  );
}

/** Lista de filas de carga dentro de una pantalla ya montada. */
export function ListSkeleton({ rows = 2, className }: { rows?: number; className?: string }) {
  return (
    <div className={cn('flex flex-col gap-2', className)} aria-busy="true">
      {Array.from({ length: rows }, (_, index) => (
        <Skeleton key={index} className="h-14 w-full" />
      ))}
    </div>
  );
}

/** Contenedor canónico de tabla (ver ui-component SKILL.md, "Tabla"). */
export function TableFrame({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={cn('overflow-x-auto rounded-xl border border-border bg-card shadow-sm', className)}>{children}</div>
  );
}
