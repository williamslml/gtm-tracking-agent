'use client';

import { ChevronLeft, ChevronRight } from 'lucide-react';
import { DayPicker, type DayPickerProps } from 'react-day-picker';
import { cn } from '../../lib/utils';
import { buttonVariants } from './button';

/** Wrapper de react-day-picker con los tokens del tema — mismo criterio que el resto de `ui/` (Popover/AlertDialog): nada de estilos por defecto de la librería, todo vía Tailwind. */
export function Calendar({ className, classNames, ...props }: DayPickerProps) {
  return (
    <DayPicker
      className={cn('p-2', className)}
      classNames={{
        months: 'flex flex-col gap-3 sm:flex-row',
        month: 'flex flex-col gap-3',
        month_caption: 'flex items-center justify-center pt-1 text-sm font-medium',
        nav: 'flex items-center justify-between absolute inset-x-1 top-1',
        button_previous: cn(buttonVariants({ variant: 'ghost', size: 'icon' }), 'h-7 w-7'),
        button_next: cn(buttonVariants({ variant: 'ghost', size: 'icon' }), 'h-7 w-7'),
        month_grid: 'w-full border-collapse',
        weekdays: 'flex',
        weekday: 'w-9 text-center text-xs font-normal text-muted-foreground',
        week: 'flex w-full mt-1',
        day: 'p-0 text-center text-sm',
        day_button: cn(
          buttonVariants({ variant: 'ghost' }),
          'h-9 w-9 p-0 font-normal shadow-none hover:shadow-none aria-selected:opacity-100'
        ),
        range_start: 'bg-primary text-primary-foreground rounded-l-md [&>button]:bg-transparent',
        range_end: 'bg-primary text-primary-foreground rounded-r-md [&>button]:bg-transparent',
        range_middle: 'bg-primary/15 [&>button]:bg-transparent',
        selected: 'bg-primary text-primary-foreground rounded-md',
        today: 'font-semibold text-primary',
        outside: 'text-muted-foreground/40',
        disabled: 'text-muted-foreground/40 opacity-50',
        hidden: 'invisible',
        ...classNames,
      }}
      components={{
        Chevron: ({ orientation }) =>
          orientation === 'left' ? <ChevronLeft className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />,
      }}
      {...props}
    />
  );
}
