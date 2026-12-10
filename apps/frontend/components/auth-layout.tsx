import * as React from 'react';
import { APP_NAME } from '../lib/app-name';
import { cn } from '../lib/utils';
import { Skeleton } from './ui/skeleton';

/** Marca de la app (inicial sobre gradiente del token primario). Compartida por todas las pantallas sin sesión. */
export function BrandMark({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex h-9 w-9 items-center justify-center rounded-lg bg-gradient-to-br from-primary to-primary/70 text-sm font-semibold text-primary-foreground shadow-sm',
        className
      )}
    >
      {APP_NAME.charAt(0).toUpperCase()}
    </span>
  );
}

/**
 * Marco común de las pantallas de acceso (login, registro, recuperar
 * contraseña, aceptar invitación, completar perfil, elegir organización).
 * Antes cada una armaba su propio contenedor: unas con `h-screen` (cortaba el
 * formulario en pantallas bajas), otras con `min-h-screen`, anchos `max-w-sm`
 * y `max-w-md` mezclados y la marca solo en el login. Ahora todas comparten
 * ancho, fondo, marca arriba y landmark `<main>`.
 */
export function AuthLayout({
  children,
  width = 'sm',
  showBrand = true,
}: {
  children: React.ReactNode;
  width?: 'sm' | 'md';
  showBrand?: boolean;
}) {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-gradient-to-b from-background to-muted/60 px-4 py-10">
      <div className={cn('flex w-full flex-col gap-6', width === 'sm' ? 'max-w-sm' : 'max-w-md')}>
        {showBrand && (
          <div className="flex items-center justify-center gap-2.5">
            <BrandMark />
            <span className="text-lg font-semibold tracking-tight text-foreground">{APP_NAME}</span>
          </div>
        )}
        {children}
      </div>
    </main>
  );
}

/** Carga de una pantalla de acceso: misma geometría que `AuthLayout` para que nada salte. */
export function AuthSkeleton({ width = 'sm', height = 'h-96' }: { width?: 'sm' | 'md'; height?: string }) {
  return (
    <AuthLayout width={width} showBrand={false}>
      <Skeleton className={cn('w-full rounded-xl', height)} />
    </AuthLayout>
  );
}
