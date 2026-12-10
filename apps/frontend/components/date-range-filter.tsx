'use client';

import { useState } from 'react';
import { CalendarRange } from 'lucide-react';
import { format } from 'date-fns';
import type { DateRange } from 'react-day-picker';
import { Button } from './ui/button';
import { Calendar } from './ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import { cn } from '../lib/utils';

/** yyyy-MM-dd en horario LOCAL (no `toISOString()`, que convierte a UTC y puede correr la fecha un día para atrás según el huso horario). */
function toIsoDate(date: Date): string {
  return format(date, 'yyyy-MM-dd');
}

function formatShort(isoDate: string): string {
  return new Date(`${isoDate}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

/**
 * Reemplaza los 2 `<input type="date">` sueltos (UI nativa del navegador,
 * inconsistente entre browsers) por un único trigger + calendario propio,
 * mismo patrón Popover que ya usa el resto de `ui/` — pedido explícito: la
 * fila de filtros de Catálogo no debe ocupar más de una línea.
 */
export function DateRangeFilter({
  sinceDate,
  untilDate,
  onChange,
  className,
}: {
  sinceDate: string;
  untilDate: string;
  onChange: (range: { sinceDate: string; untilDate: string }) => void;
  className?: string;
}) {
  const [open, setOpen] = useState(false);

  const selected: DateRange | undefined =
    sinceDate || untilDate
      ? {
          from: sinceDate ? new Date(`${sinceDate}T00:00:00`) : undefined,
          to: untilDate ? new Date(`${untilDate}T00:00:00`) : undefined,
        }
      : undefined;

  function handleSelect(range: DateRange | undefined) {
    onChange({
      sinceDate: range?.from ? toIsoDate(range.from) : '',
      untilDate: range?.to ? toIsoDate(range.to) : '',
    });
  }

  const label = sinceDate && untilDate ? `${formatShort(sinceDate)} – ${formatShort(untilDate)}` : 'Rango de fechas';

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" className={cn('h-9 min-w-0 text-sm font-normal', className)}>
          <CalendarRange className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">{label}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-2" align="start">
        <Calendar mode="range" selected={selected} onSelect={handleSelect} numberOfMonths={1} />
        {(sinceDate || untilDate) && (
          <Button
            variant="ghost"
            size="sm"
            className="w-full"
            onClick={() => {
              onChange({ sinceDate: '', untilDate: '' });
              setOpen(false);
            }}
          >
            Limpiar rango
          </Button>
        )}
      </PopoverContent>
    </Popover>
  );
}
