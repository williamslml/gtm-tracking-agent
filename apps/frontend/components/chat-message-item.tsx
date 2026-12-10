'use client';

/**
 * Un mensaje del hilo del chat: burbuja simple o tarjeta de proceso, con los
 * controles de selección visual y el botón para editar un mensaje propio.
 */
import { ExternalLink } from 'lucide-react';
import type { ChatUIMessage } from '../lib/chat-transport';
import { messageText } from '../lib/chat-message-text';
import type { ManualPickRequest } from '../lib/manual-pick-tool-result';
import type { ProcessCard as ProcessCardModel } from '../lib/process-card';
import { Button } from './ui/button';
import { ChatMessageMarkdown } from './chat-message-markdown';
import { ChatAvatar } from './chat-avatar';
import { ProcessCard } from './process-card';

/** `HH:MM` en hora local del navegador — mismo criterio de simplicidad que el resto de horarios de la UI, sin fecha (la conversación ya se ve agrupada por día en "Recientes"). */
function formatSentAt(sentAt: number | undefined): string | null {
  if (!sentAt) return null;
  return new Date(sentAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/** `awaiting`: el chat espera la selección; `received`: ya llegó; `stale`: venció o quedó sin hacer. */
export type PickState = 'awaiting' | 'received' | 'stale';

/** Botón para abrir el selector en el sitio mientras se espera la selección, el aviso de que ya llegó, o la forma de pedirla otra vez. */
function PickControls({
  pick,
  state,
  onRequestAgain,
}: {
  pick: ManualPickRequest;
  state: PickState;
  onRequestAgain?: () => void;
}) {
  if (state === 'received') return <p className="mt-1 px-1 text-xs text-muted-foreground">Selección recibida.</p>;
  if (state === 'stale') {
    return (
      <div className="mt-2 flex flex-col gap-1.5">
        <p className="px-1 text-xs text-muted-foreground">Esta selección ya no está activa.</p>
        {onRequestAgain && (
          <Button type="button" size="sm" variant="outline" className="self-start" onClick={onRequestAgain}>
            Pedir la selección de nuevo
          </Button>
        )}
      </div>
    );
  }
  return (
    <div className="mt-2 flex flex-col gap-1.5">
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="self-start"
        onClick={() => {
          // Defensa en profundidad: el link es server-side, pero un
          // esquema raro (`javascript:`) no debe abrirse (auditoría
          // 2026-09-19).
          try {
            if (new URL(pick.link).protocol === 'https:') window.open(pick.link, '_blank', 'noopener,noreferrer');
          } catch {
            // Link malformado: no se abre nada.
          }
        }}
      >
        <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
        Abrir selector en el sitio
      </Button>
      <p className="px-1 text-xs text-muted-foreground">Esperando tu selección en el sitio…</p>
    </div>
  );
}

export function ChatMessageItem({
  message,
  card,
  pick,
  pickState,
  actionable,
  isBusy,
  userInitial,
  onReply,
  onValidate,
  onEdit,
}: {
  message: ChatUIMessage;
  card: ProcessCardModel | null;
  pick: ManualPickRequest | null;
  pickState: PickState;
  actionable: boolean;
  isBusy: boolean;
  userInitial: string;
  onReply: (reply: string) => void;
  onValidate: (itemId: string) => void;
  onEdit: (message: ChatUIMessage) => void;
}) {
  const text = messageText(message);
  const pickControls = pick && (
    <PickControls
      pick={pick}
      state={pickState}
      onRequestAgain={actionable ? () => onReply('Vuelve a pedirme la selección en el sitio, la anterior ya no está activa.') : undefined}
    />
  );
  const sentAtLabel = formatSentAt(message.metadata?.sentAt);

  return (
    <div
      className={`flex min-w-0 max-w-[90%] gap-3 ${message.role === 'user' ? 'flex-row-reverse self-end' : 'self-start'} ${card ? 'w-full' : ''}`}
    >
      <ChatAvatar role={message.role === 'user' ? 'user' : 'assistant'} userInitial={userInitial} />
      <div className={`flex min-w-0 flex-col gap-1 ${message.role === 'user' ? 'items-end' : 'items-start'} ${card ? 'flex-1' : ''}`}>
        {card && (
          <ProcessCard
            card={card}
            sentAt={message.metadata?.sentAt}
            actionable={actionable}
            onReply={onReply}
            onValidate={onValidate}
            validating={card.stages.some((stage) => stage.id === 'qa' && stage.status === 'running')}
          >
            {text && (
              <div data-testid="chat-message" className="min-w-0 break-words text-sm text-foreground">
                <ChatMessageMarkdown text={text} />
              </div>
            )}
            {pickControls}
          </ProcessCard>
        )}
        {!card && text && (
          <div className={`flex items-center gap-2 px-1 ${message.role === 'user' ? 'justify-end' : 'justify-start'}`}>
            {sentAtLabel && <span className="text-[10px] text-muted-foreground">{sentAtLabel}</span>}
            {message.role === 'user' && (
              <button
                type="button"
                onClick={() => onEdit(message)}
                disabled={isBusy}
                className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline disabled:pointer-events-none disabled:opacity-50"
              >
                Editar
              </button>
            )}
          </div>
        )}
        {!card && text && (
          <div
            data-testid="chat-message"
            className={
              message.role === 'user'
                ? 'min-w-0 break-words rounded-2xl rounded-br-sm bg-gradient-to-b from-primary to-primary/90 px-4 py-2 text-sm text-primary-foreground shadow-sm'
                : 'min-w-0 break-words rounded-2xl rounded-bl-sm border border-border bg-muted px-4 py-2 text-sm text-foreground shadow-sm'
            }
          >
            {message.role === 'assistant' ? <ChatMessageMarkdown text={text} /> : text}
          </div>
        )}
        {!card && pickControls}
      </div>
    </div>
  );
}

/** Indicador de "escribiendo" mientras el turno todavía no empezó a llegar. */
export function ChatTypingIndicator({ userInitial }: { userInitial: string }) {
  return (
    <div role="status" aria-live="polite" className="flex max-w-[90%] gap-3 self-start">
      <ChatAvatar role="assistant" userInitial={userInitial} />
      <div className="flex items-center gap-1 px-1 py-2">
        <span className="sr-only">Escribiendo…</span>
        <span aria-hidden="true" className="flex items-center gap-1">
          <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-muted-foreground [animation-delay:-0.3s]" />
          <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-muted-foreground [animation-delay:-0.15s]" />
          <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-muted-foreground" />
        </span>
      </div>
    </div>
  );
}
