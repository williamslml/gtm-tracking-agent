'use client';

import { cn } from '../lib/utils';
import { Button } from './ui/button';

/** El backend admite como máximo 7 días. */
export type TimeRange = '24h' | '48h' | '7d';

const TIME_RANGES: { value: TimeRange; label: string }[] = [
  { value: '24h', label: '24h' },
  { value: '48h', label: '48h' },
  { value: '7d', label: '7d' },
];

export function TimeRangeSelector({
  value,
  onChange,
  className,
}: {
  value: TimeRange;
  onChange: (range: TimeRange) => void;
  className?: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label="Rango de tiempo"
      className={cn('inline-flex gap-0.5 rounded-md bg-muted p-0.5', className)}
    >
      {TIME_RANGES.map((option) => (
        <Button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          variant="ghost"
          size="sm"
          onClick={() => onChange(option.value)}
          className={cn(
            'h-7 px-2 text-xs',
            value === option.value && 'bg-background text-foreground shadow-sm'
          )}
        >
          {option.label}
        </Button>
      ))}
    </div>
  );
}

/** Convierte TimeRange a horas numéricas para el backend. */
export function hoursFromTimeRange(range: TimeRange): number {
  switch (range) {
    case '24h':
      return 24;
    case '48h':
      return 48;
    case '7d':
      return 168;
  }
}
