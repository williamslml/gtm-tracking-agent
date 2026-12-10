import Link from 'next/link';
import { Button } from '../components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card';

/** Página 404 con el diseño de la app — sin esto, una URL inválida mostraba la genérica de Next.js. */
export default function NotFound() {
  return (
    <div className="flex h-screen items-center justify-center bg-background p-6">
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle>No encontramos esta página</CardTitle>
          <CardDescription>Puede que el enlace esté roto o la pantalla ya no exista.</CardDescription>
        </CardHeader>
        <CardContent>
          <Button asChild>
            <Link href="/">Volver al chat</Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
