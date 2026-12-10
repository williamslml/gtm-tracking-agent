'use client';

import { Suspense, useMemo, useRef, useState } from 'react';
import { useChat } from '@ai-sdk/react';
import { toast } from 'sonner';
import { backendFetch } from '../lib/backend-fetch';
import { MessageSquare, X } from 'lucide-react';
import { useCurrentUser } from '../hooks/use-current-user';
import { useActiveProperties } from '../hooks/use-active-properties';
import { cn } from '../lib/utils';
import { isDemoModeEnabled } from '../lib/demo-mode';
import { DEMO_MONITORING_CHAT_NOTICE } from '../lib/demo-data';
import { demoResponseToStream, trimChatHistory, type ChatUIMessage } from '../lib/chat-transport';
import { messageText } from '../lib/chat-message-text';
import {
  MONITORING_CHAT_KEY,
  clearStoredChatState,
  loadStoredChatState,
  saveStoredChatState,
} from '../lib/chat-storage';
import { Button } from './ui/button';
import { Textarea } from './ui/textarea';

/**
 * Widget flotante de chat de monitoreo — Fase 5.
 * Se muestra dentro de la pantalla `/monitoring`, NO en el chat general (`/`).
 * Envía `context: 'monitoring'` al backend para que use el system prompt de
 * monitoreo, tools inline y health summary.
 *
 * En modo sandbox (GAP-2) el widget se ve y
 * permite escribir, pero la respuesta de IA nunca se simula ni llega al
 * backend real: responde en local con `DEMO_MONITORING_CHAT_NOTICE`.
 *
 * Historial guardado en localStorage con TTL de 30 días (mismo contrato que
 * el chat general, ver lib/chat-storage.ts) y borrable a mano con "Limpiar".
 */

function MonitoringChatWidgetInner({
  isExpanded,
  onClose,
}: {
  isExpanded: boolean;
  onClose: () => void;
}) {
  const [input, setInput] = useState('');
  const { userId } = useCurrentUser();
  const { activeAliases } = useActiveProperties();

  const userIdRef = useRef(userId);
  userIdRef.current = userId;
  const activeAliasesRef = useRef(activeAliases);
  activeAliasesRef.current = activeAliases;

  const transport = useMemo(
    () =>
      createMonitoringTransport(
        () => userIdRef.current,
        () => activeAliasesRef.current
      ),
    []
  );

  const savedState = useMemo(() => loadStoredChatState<ChatUIMessage>(MONITORING_CHAT_KEY), []);

  const { messages, sendMessage, status, setMessages } = useChat<ChatUIMessage>({
    transport,
    messages: savedState && savedState.messages.length > 0 ? savedState.messages : undefined,
    onFinish: ({ messages: finalMessages }) => {
      saveStoredChatState(MONITORING_CHAT_KEY, trimChatHistory(finalMessages as ChatUIMessage[]));
    },
    onError: (error) => {
      toast.error(error instanceof Error ? error.message : 'No se pudo enviar el mensaje.');
    },
  });

  const isBusy = status === 'submitted' || status === 'streaming';

  function handleSend() {
    const text = input.trim();
    if (!text || isBusy) return;
    setInput('');
    void sendMessage({ text });
  }

  function handleClear() {
    setMessages([]);
    clearStoredChatState(MONITORING_CHAT_KEY);
  }

  return (
    <div
      role="dialog"
      aria-label="Chat de monitoreo"
      // Cerrado sigue montado para no perder la conversación, pero fuera del
      // alcance del teclado y de los lectores de pantalla.
      inert={!isExpanded}
      className={cn(
        'flex flex-col overflow-hidden rounded-lg border bg-background shadow-lg transition-all',
        isExpanded ? 'fixed bottom-20 right-4 z-50 h-[480px] w-[380px]' : 'h-0 w-0 opacity-0'
      )}
    >
      <div className="flex items-center justify-between border-b px-4 py-2">
        <p className="text-sm font-medium text-foreground">Analista de monitoreo</p>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={handleClear}
            className="h-7 px-2 text-xs text-muted-foreground"
          >
            Limpiar
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onClose}
            aria-label="Cerrar chat"
            className="h-7 w-7 p-0"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>
      </div>

      <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-4">
        {messages.length === 0 && (
          <p className="py-8 text-center text-sm text-muted-foreground">
            Pregúntale al analista sobre la salud del seguimiento en tus propiedades.
          </p>
        )}
        {messages
          .filter((message) => !message.metadata?.hidden)
          .map((message) => {
            const text = messageText(message);
            if (!text) return null;
            return (
              <div
                key={message.id}
                className={message.role === 'user' ? 'ml-auto max-w-[85%]' : 'mr-auto max-w-[85%]'}
              >
                <div
                  className={
                    message.role === 'user'
                      ? 'rounded-lg bg-primary px-3 py-2 text-sm text-primary-foreground'
                      : 'rounded-lg bg-muted px-3 py-2 text-sm text-foreground'
                  }
                >
                  {text}
                </div>
              </div>
            );
          })}
        {status === 'submitted' && (
          <div className="mr-auto max-w-[85%] rounded-lg bg-muted px-3 py-2 text-sm text-muted-foreground">
            Analizando…
          </div>
        )}
      </div>

      <form
        onSubmit={(event) => {
          event.preventDefault();
          handleSend();
        }}
        className="flex items-end gap-2 border-t p-3"
      >
        <Textarea
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              handleSend();
            }
          }}
          placeholder="Por ejemplo: ¿cómo va el evento purchase?"
          disabled={isBusy}
          className="flex-1"
        />
        <Button type="submit" disabled={isBusy || input.trim().length === 0} size="sm">
          Enviar
        </Button>
      </form>
    </div>
  );
}

/**
 * Botón flotante + widget de chat — controla el estado expandido/colapsado.
 * Se renderiza DENTRO de `monitoring-panel.tsx`.
 */
export function MonitoringChatWidget() {
  const [isExpanded, setIsExpanded] = useState(false);

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => setIsExpanded(!isExpanded)}
        aria-expanded={isExpanded}
        aria-label="Abrir chat de monitoreo"
        className="fixed bottom-4 right-4 z-50 h-10 w-10 rounded-full p-0 shadow-lg"
      >
        <MessageSquare className="h-4 w-4" aria-hidden="true" />
      </Button>
      <Suspense fallback={null}>
        <MonitoringChatWidgetInner
          isExpanded={isExpanded}
          onClose={() => setIsExpanded(false)}
        />
      </Suspense>
    </>
  );
}

/**
 * Transporte del chat de monitoreo — igual que `createChatTransport` pero
 * agrega `context: 'monitoring'` al body. El backend (runChatTurn) detecta
 * este contexto y usa el MONITORING_SYSTEM_PROMPT, health summary, y tools
 * inline en vez de las tools MCP del chat general.
 */
import type { ChatTransport } from 'ai';
import { parseJsonEventStream, uiMessageChunkSchema } from 'ai';

function createMonitoringTransport(
  getUserId: () => string,
  getActivePropertyAliases: () => string[]
): ChatTransport<ChatUIMessage> {
  return {
    async sendMessages({ messages, abortSignal }) {
      const userId = getUserId();
      const activePropertyAliases = getActivePropertyAliases();
      const trimmedMessages = trimChatHistory(messages);

      // GAP-2 del sandbox: el widget se ve y
      // permite escribir, pero la respuesta de IA nunca se simula y este fetch
      // jamás se ejecuta en demo — se responde en local con el aviso estático
      // y el mismo formato de stream que usa el chat principal.
      if (isDemoModeEnabled()) {
        return demoResponseToStream({ text: DEMO_MONITORING_CHAT_NOTICE });
      }

      const response = await backendFetch(`/api/backend/users/${userId}/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ messages: trimmedMessages, activePropertyAliases, context: 'monitoring' }),
        signal: abortSignal,
      });

      if (!response.ok || !response.body) {
        const errorBody = await response.json().catch(() => null);
        const message =
          errorBody && typeof errorBody === 'object' && typeof errorBody.message === 'string'
            ? errorBody.message
            : 'No se pudo enviar el mensaje.';
        throw new Error(message);
      }

      // `response.body` es el stream de bytes SSE crudo: hay que decodificarlo
      // con `parseJsonEventStream` + `uiMessageChunkSchema`, igual que el chat
      // general (`lib/chat-transport.ts`). Devolverlo con un cast mentiroso a
      // `ReadableStream<UIMessageChunk>` hacía que `useChat` leyera
      // `chunk.type` de un `Uint8Array` (siempre `undefined`) y el widget
      // quedara en "Analizando…" para siempre contra el backend real.
      return parseJsonEventStream({ stream: response.body, schema: uiMessageChunkSchema }).pipeThrough(
        new TransformStream({
          transform(chunk, controller) {
            if (!chunk.success) throw chunk.error;
            controller.enqueue(chunk.value);
          },
        })
      );
    },
    async reconnectToStream() {
      return null;
    },
  };
}
