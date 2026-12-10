import { AlertCircle } from 'lucide-react';
import { Button } from './ui/button';

/** Estado de error inline reusado por los paneles por-propiedad — sin esto, un fetch fallido dejaba el skeleton de carga colgado para siempre. Con ícono y `role="alert"` para que se distinga de un texto informativo y lo anuncien los lectores de pantalla. */
export function ErrorState({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div
      role="alert"
      className="flex flex-col gap-3 rounded-xl border border-destructive/30 bg-destructive/5 p-4 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="flex items-start gap-3">
        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
        <p className="text-sm text-foreground">{message}</p>
      </div>
      <Button variant="outline" size="sm" onClick={onRetry} className="shrink-0 self-start sm:self-auto">
        Reintentar
      </Button>
    </div>
  );
}
