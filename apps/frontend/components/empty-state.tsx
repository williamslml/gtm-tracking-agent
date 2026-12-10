import type { LucideIcon } from 'lucide-react';
import { cn } from '../lib/utils';

/**
 * Estado vacío reusado por los paneles (sin resultados, sin propiedad conectada, sin nada publicado todavía) — el ícono vive dentro de un fondo circular en vez de flotar solo, para que la pantalla vacía se sienta parte de la app y no un placeholder.
 *
 * `title` y `action` son opcionales: cuando el vacío implica una acción (conectar, crear, limpiar filtros) el control va acá mismo, nunca solo el texto. `variant="inline"` es para vacíos dentro de una tabla/pestaña ya encabezada (ej. "ningún resultado con este filtro"), con borde punteado y menos alto.
 */
export function EmptyState({
  icon: Icon,
  title,
  message,
  action,
  variant = 'page',
  className,
}: {
  icon: LucideIcon;
  title?: string;
  message: string;
  action?: React.ReactNode;
  variant?: 'page' | 'inline';
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center gap-3 text-center',
        variant === 'page'
          ? 'flex-1 rounded-xl border border-dashed border-border bg-card/40 px-6 py-16'
          : 'rounded-lg border border-dashed border-border px-4 py-8',
        className
      )}
    >
      <div className="flex h-12 w-12 items-center justify-center rounded-full bg-muted">
        <Icon className="h-5 w-5 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
      </div>
      {title && <p className="text-sm font-semibold text-foreground">{title}</p>}
      <p className="max-w-sm text-sm leading-relaxed text-muted-foreground">{message}</p>
      {action && <div className="mt-1 flex flex-wrap items-center justify-center gap-2">{action}</div>}
    </div>
  );
}
