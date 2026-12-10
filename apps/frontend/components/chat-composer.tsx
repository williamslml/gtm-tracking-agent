'use client';

/**
 * Parte inferior del chat: la caja de texto para responder, el aviso de
 * conversación cerrada y el diálogo para editar y reenviar un mensaje propio.
 */
import { ArrowUp, MessageCircle, Square } from 'lucide-react';
import type { CatalogRow } from '../lib/types';
import { Button } from './ui/button';
import { Textarea } from './ui/textarea';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from './ui/dialog';
import { RepairEvent } from './repair-event';

const COMPOSER_PLACEHOLDER = 'Cuéntame qué elemento quieres medir, en qué página está y qué datos capturar.';

export function ChatComposer({
  value,
  onChange,
  onSend,
  onStop,
  isBusy,
}: {
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  onStop: () => void;
  isBusy: boolean;
}) {
  return (
    <div className="sticky bottom-4 z-10 mx-auto flex w-full max-w-[62rem] flex-col gap-2">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onSend();
        }}
      >
        <div className="relative">
          <Textarea
            value={value}
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                onSend();
              }
            }}
            placeholder={COMPOSER_PLACEHOLDER}
            disabled={isBusy}
            rows={1}
            // min-h-11 (2.75rem) + 30% (pedido explícito) = 3.575rem. Deja
            // scrollear internamente si el texto no entra (comportamiento
            // nativo del textarea, sin agregar overflow-y-auto a mano) pero
            // sin mostrar la barra de scroll (pedido explícito: "la UI de
            // scroll no lo quiero ver") — scrollbar-width/-ms-overflow-style
            // para Firefox/Edge legado, ::-webkit-scrollbar para Chrome/Safari.
            // placeholder:text-transparent: el placeholder nativo sigue ahí
            // para accesibilidad/tests (getByPlaceholderText) pero invisible —
            // el que se ve es el overlay de abajo, con ícono (pedido
            // explícito: "agrega un icono de chat al inicio de placeholder";
            // un <textarea> nativo no puede llevar un ícono dentro del
            // placeholder, solo texto).
            className="min-h-[3.575rem] resize-none rounded-2xl bg-card pr-20 shadow-lg placeholder:text-center placeholder:text-transparent [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          />
          {value.length === 0 && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 left-0 right-20 flex items-center justify-center gap-2 px-3 text-sm text-muted-foreground"
            >
              <MessageCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="truncate">{COMPOSER_PLACEHOLDER}</span>
            </div>
          )}
          {/* Un solo botón, nunca los dos a la vez (pedido explícito) — cambia de "Enviar" a "Detener" mientras la IA está pensando/escribiendo, en vez de mostrar ambos lado a lado. */}
          <div className="absolute right-2 top-1/2 -translate-y-1/2">
            {isBusy ? (
              <Button
                type="button"
                variant="outline"
                size="icon"
                onClick={onStop}
                aria-label="Detener"
                className="h-8 w-8 shrink-0 rounded-full p-0 leading-none"
              >
                <Square className="h-3.5 w-3.5 shrink-0" aria-hidden="true" fill="currentColor" />
              </Button>
            ) : (
              <Button
                type="submit"
                size="icon"
                disabled={value.trim().length === 0}
                aria-label="Enviar"
                className="h-8 w-8 shrink-0 rounded-full p-0 leading-none"
              >
                <ArrowUp className="h-4 w-4 shrink-0" aria-hidden="true" />
              </Button>
            )}
          </div>
        </div>
      </form>
    </div>
  );
}

/** Aviso que reemplaza la caja de texto cuando todo lo de la conversación ya se publicó. */
export function ChatClosedBanner({
  publishedEvents,
  onReopen,
  onRepair,
  onNewConversation,
}: {
  publishedEvents: CatalogRow[];
  onReopen: () => void;
  onRepair: (request: string) => void;
  onNewConversation: () => void;
}) {
  return (
    <div className="sticky bottom-4 z-10 mx-auto flex w-full max-w-[62rem] flex-wrap items-center justify-between gap-3 rounded-2xl border border-primary-subtle bg-card px-4 py-3 shadow-lg">
      <p role="status" className="text-sm text-foreground">
        Este seguimiento ya está publicado. La conversación quedó cerrada.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" onClick={onReopen}>
          Reabrir para corregir
        </Button>
        <RepairEvent events={publishedEvents} onRepair={onRepair} />
        <Button type="button" size="sm" onClick={onNewConversation}>
          Nueva conversación
        </Button>
      </div>
    </div>
  );
}

/**
 * Editar y reenviar un mensaje propio ya enviado (pedido explícito) — en un
 * diálogo, nunca en el lugar (la burbuja original se achica a su contenido y
 * el textarea colapsaba al mínimo). Cerrar el diálogo (X, Escape, clic
 * afuera) descarta la edición — mismo criterio que el diálogo de contraseña
 * de account-panel.tsx.
 */
export function EditMessageDialog({
  open,
  text,
  onTextChange,
  onClose,
  onResend,
}: {
  open: boolean;
  text: string;
  onTextChange: (text: string) => void;
  onClose: () => void;
  onResend: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>Editar mensaje</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          <Textarea
            value={text}
            onChange={(event) => onTextChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                onResend();
              }
            }}
            autoFocus
            className="min-h-32 resize-none"
          />
          <div className="flex justify-end">
            <Button type="button" disabled={text.trim().length === 0} onClick={onResend}>
              Guardar y reenviar
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
