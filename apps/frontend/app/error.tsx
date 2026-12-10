'use client';

import { Button } from '../components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card';

/**
 * Límite de error de Next.js para toda la app (ver https://nextjs.org/docs/app/api-reference/file-conventions/error).
 * Sin este archivo, un error no capturado mostraba la pantalla genérica de
 * Next.js — nada del diseño de la app, ni una acción clara para seguir.
 */
export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="flex h-screen items-center justify-center bg-background p-6">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle>Algo salió mal</CardTitle>
          <CardDescription>No pudimos mostrar esta pantalla. Inténtalo nuevamente.</CardDescription>
        </CardHeader>
        <CardContent>
          <Button onClick={() => reset()}>Reintentar</Button>
        </CardContent>
      </Card>
    </div>
  );
}
