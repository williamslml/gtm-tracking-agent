import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/utils';

/**
 * `success`/`warning`/`destructive` usan la versión "subtle" (fondo claro +
 * texto oscuro, mismo matiz) de los tokens de estado — pedido explícito:
 * las pastillas de estado se veían "muy coloridas e intensas", el objetivo
 * es el tono suave de la plantilla de referencia. Los botones (ej. "Vigente")
 * siguen usando el color sólido intenso — son tokens separados a propósito.
 */
const badgeVariants = cva('inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium', {
  variants: {
    variant: {
      default: 'bg-muted text-muted-foreground',
      primary: 'bg-primary-subtle text-primary-subtle-foreground',
      success: 'bg-success-subtle text-success-subtle-foreground',
      warning: 'bg-warning-subtle text-warning-subtle-foreground',
      destructive: 'bg-destructive-subtle text-destructive-subtle-foreground',
      info: 'bg-info-subtle text-info-subtle-foreground',
    },
  },
  defaultVariants: { variant: 'default' },
});

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement>, VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant, className }))} {...props} />;
}
