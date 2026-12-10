'use client';

import * as React from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X, type LucideIcon } from 'lucide-react';
import { cn } from '../../lib/utils';

export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;

export function DialogContent({
  className,
  children,
  ...props
}: React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content>) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-foreground/20 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0" />
      <DialogPrimitive.Content
        className={cn(
          // Un popup largo se desplaza por dentro en vez de salirse de la ventana.
          'fixed left-1/2 top-1/2 z-50 max-h-[calc(100vh-4rem)] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl border border-border bg-card p-6 text-card-foreground shadow-lg',
          'data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95',
          className
        )}
        {...props}
      >
        {children}
        {/*
          El botón de cerrar se ancla a la MISMA banda vertical que el header:
          el header arranca a 16px del borde (`-mt-2`) y ocupa 32px (`h-8`),
          así que esta caja de 32px desde `top-4` lo deja centrado
          verticalmente contra el ícono o el título, en cualquier popup.
          `right-6` lo alinea con el borde derecho del contenido (los headers
          con `-mx-6 px-6` vuelven a dejar 24px de margen).
        */}
        <DialogPrimitive.Close className="absolute right-6 top-4 flex h-8 items-center text-muted-foreground hover:text-foreground">
          <X className="h-4 w-4" />
          <span className="sr-only">Cerrar</span>
        </DialogPrimitive.Close>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}

interface DialogHeaderProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Ícono en un círculo de acento a la izquierda del título/descripción — ver alertas-de-eliminacion-plantilla.png. Sin esto, se comporta igual que antes. */
  icon?: LucideIcon;
  variant?: 'destructive' | 'neutral';
}

export function DialogHeader({
  className,
  icon: Icon,
  variant = 'destructive',
  children,
  ...props
}: DialogHeaderProps) {
  // `-mt-2` + `mb-4`: el `DialogContent` arranca con `p-6` (24px) y el header
  // ocupa una banda de 32px (`min-h-8` / ícono `h-8`). Sin el `-mt-2` quedaban
  // 24px arriba y 16px abajo (el usuario lo veía descentrado); con el ajuste
  // quedan 16px de cada lado y el alto total se mantiene igual.
  if (!Icon) {
    return (
      <div className={cn('-mt-2 mb-4 flex min-h-8 flex-col justify-center gap-1', className)} {...props}>
        {children}
      </div>
    );
  }
  return (
    <div className={cn('-mt-2 mb-4 flex items-start gap-3', className)} {...props}>
      <span
        className={cn(
          'flex h-8 w-8 shrink-0 items-center justify-center rounded-full',
          variant === 'destructive' ? 'bg-destructive/10 text-destructive' : 'bg-muted text-muted-foreground'
        )}
        aria-hidden="true"
      >
        <Icon className="h-4 w-4" />
      </span>
      <div className="flex flex-col gap-1 pt-1">{children}</div>
    </div>
  );
}

export function DialogTitle({ className, ...props }: React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>) {
  return <DialogPrimitive.Title className={cn('text-base font-medium', className)} {...props} />;
}

export function DialogDescription({
  className,
  ...props
}: React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>) {
  return <DialogPrimitive.Description className={cn('text-sm text-muted-foreground', className)} {...props} />;
}
