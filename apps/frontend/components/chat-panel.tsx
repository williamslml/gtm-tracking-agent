'use client';

import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useChat } from '@ai-sdk/react';
import { toast } from 'sonner';
import { Sparkles } from 'lucide-react';
import { useCurrentUser } from '../hooks/use-current-user';
import { useActiveProperties } from '../hooks/use-active-properties';
import { useElementPickStatus } from '../hooks/use-element-pick';
import { extractManualPickRequest, type ManualPickRequest } from '../lib/manual-pick-tool-result';
import { buildProcessCard } from '../lib/process-card';
import { usePendingItems, useRunQa } from '../hooks/use-pending-items';
import { usePlatformConsents } from '../hooks/use-platform-consents';
import { useOrganizationContainerRoles } from '../hooks/use-container-role';
import { hubOf, withPairs } from '../lib/property-pairs';
import { isDesktopRuntime } from '../lib/backend-fetch';
import { useCatalog } from '../hooks/use-catalog';
import { isPublishedConversation } from '../lib/conversation-status';
import { RepairEvent } from './repair-event';
import { consumeChatHandoff, type ChatHandoff } from '../lib/chat-handoff';
import { createChatTransport, type ChatUIMessage } from '../lib/chat-transport';
import { messageText } from '../lib/chat-message-text';
import { saveActiveTurn, useConversationStore, getConversationState, getConversationSwitchNonce, setConversationOwner, reopenConversation, startNewConversation } from '../lib/chat-conversations';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { EmptyState } from './empty-state';
import { ChatFirstMessageForm } from './chat-first-message-form';
import { ChatMessageItem, ChatTypingIndicator, type PickState } from './chat-message-item';
import { ChatClosedBanner, ChatComposer, EditMessageDialog } from './chat-composer';

/** `useActiveProperties()` depende de `useSearchParams` — necesita su propio borde de Suspense (mismo criterio que `workspace-picker.tsx` en el sidebar). */
export function ChatPanel() {
  return (
    <Suspense fallback={null}>
      <ChatPanelInner />
    </Suspense>
  );
}

/** Tope del resultado del pick que viaja en el mensaje (la ruta corta en 8000). */
const MAX_PICK_RESULT_CHARS = 4_000;
const PICK_CONTINUATION_PREFIX = 'Ya hice la selección en el sitio.';
function serializarPickRecortado(result: unknown): string {
  const texto = JSON.stringify(result ?? {});
  return texto.length > MAX_PICK_RESULT_CHARS ? `${texto.slice(0, MAX_PICK_RESULT_CHARS)}… (recortado)` : texto;
}

/**
 * Una selección se dio por recibida solo si después del mensaje que la pidió
 * está la continuación oculta con lo capturado. Se lee del historial, así que
 * sobrevive a recargar la página: una selección que quedó sin hacer ya no
 * aparece como recibida.
 */
function pickWasAnswered(messages: ChatUIMessage[], pickMessageId: string): boolean {
  const index = messages.findIndex((message) => message.id === pickMessageId);
  return messages
    .slice(index + 1)
    .some((message) => message.role === 'user' && message.metadata?.hidden && messageText(message).startsWith(PICK_CONTINUATION_PREFIX));
}

/**
 * Burbujas de chat sin decoración excesiva — diferenciadas por alineación y
 * color de fondo, no por bordes/sombras (ver skill ui-component). Sobre qué
 * propiedad(es) trabaja el chat ya no se elige acá — se elige una sola vez
 * desde el selector del sidebar (`workspace-picker.tsx`, pedido explícito,
 * ver Sidebar-plantilla.htm) y este componente solo lo muestra de forma
 * informativa. El gate técnico real sigue siendo
 * `restrictToolsToAccessibleProperties()` en el backend.
 *
 * Streaming real (ARCHITECTURE.md): `useChat` reemplaza la mutación de
 * TanStack Query de antes — `messages` es el propio estado vivo del chat
 * (texto y tool calls van apareciendo a medida que llegan, no todo junto al
 * final del turno), así que ya no hace falta un `useState` local para los
 * mensajes.
 */
function ChatPanelInner() {
  const [input, setInput] = useState('');
  const { userId, name, username, email } = useCurrentUser();
  const userDisplayName = name || username || email || '';
  const userInitial = userDisplayName.charAt(0).toUpperCase();
  const { activeAliases: chosenAliases, properties, toggleProperty } = useActiveProperties();
  const placementPolicy = useOrganizationContainerRoles().data?.roles;
  // Con propiedades conectadas (constructor y hub), el chat trabaja con las dos.
  const activeAliases = withPairs(placementPolicy, chosenAliases, properties.map((property) => property.alias));
  const activeProperty = properties.find((property) => activeAliases.includes(property.alias));
  // Estado real de la validación para las tarjetas de proceso.
  const { data: ownPendingItems } = usePendingItems(activeProperty?.alias ?? null, null);
  const pairedAlias = activeAliases.find((alias) => alias !== activeProperty?.alias) ?? null;
  const { data: pairedPendingItems } = usePendingItems(pairedAlias, null);
  const pendingItems = [ownPendingItems, pairedPendingItems].flatMap((items) => (Array.isArray(items) ? items : []));
  const { data: consents } = usePlatformConsents(hubOf(placementPolicy, activeProperty?.alias ?? null));
  const platforms = (consents?.consents ?? []).flatMap((consent) =>
    !consent.revokedAt && consent.alias ? [{ alias: consent.alias, platform: consent.platform }] : []
  );
  const runQa = useRunQa(activeProperty?.alias ?? null, null);
  const runPairedQa = useRunQa(pairedAlias, null);
  const [validatingId, setValidatingId] = useState<string>();
  function validate(itemId: string) {
    setValidatingId(itemId);
    // Cada elemento se valida en la propiedad a la que pertenece.
    const isPaired = Array.isArray(pairedPendingItems) && pairedPendingItems.some((item) => item.id === itemId);
    (isPaired ? runPairedQa : runQa).mutate([itemId], {
      onSuccess: (result) => {
        // Si no quedó en cola, la tarjeta no va a cambiar de estado: se libera el botón.
        if (result.queued === 0) setValidatingId(undefined);
      },
      onError: (error) => {
        setValidatingId(undefined);
        toast.error(error instanceof Error ? error.message : 'No se pudo validar.');
      },
    });
  }
  // Selección visual asistida (ARCHITECTURE.md, junto a QA manual) — la
  // selección pendiente más reciente que el chat está esperando. `null`
  // mientras no haya ninguna, o apenas se resuelve.
  const [activePick, setActivePick] = useState<ManualPickRequest | null>(null);
  const pickStatus = useElementPickStatus(activePick?.pickId ?? null);

  // Identidad estable del transporte (no se recrea en cada render, mismo
  // criterio que evita resetear el chat) — pero SIN quedar pegado al
  // userId/activeAliases del primer render: bug real encontrado, un closure
  // armado una sola vez dentro de useMemo(() => ..., []) queda CONGELADO en
  // lo que valían esas variables en ese primer render (activeAliases
  // arranca vacío hasta que useActiveProperties() resuelve) — nunca ve los
  // valores reales después. Los refs sí se actualizan en cada render, así
  // que las funciones que arma el transporte siempre leen el valor actual.
  const userIdRef = useRef(userId);
  // Conversación a la que pertenece el turno: se actualiza sólo cuando NO hay una
  // respuesta en camino, así que si el usuario cambia de conversación mientras la
  // IA responde, el turno se guarda en la suya y no en la nueva (auditoría
  // 2026-09-19).
  const conversacionDelTurno = useRef<string | null>(null);
  userIdRef.current = userId;
  const activeAliasesRef = useRef(activeAliases);
  activeAliasesRef.current = activeAliases;
  const transport = useMemo(
    () => createChatTransport(() => userIdRef.current, () => activeAliasesRef.current),
    []
  );

  // Historial vivo de la conversación activa — la lista "Recientes" del
  // sidebar (lib/chat-conversations.ts). Cada conversación persiste su propio
  // historial y sus picks ya vistos; refresco/navegación no lo borran.
  const { conversations, activeConversationId } = useConversationStore();
  const activeConversation = activeConversationId
    ? conversations.find((conversation) => conversation.id === activeConversationId)
    : undefined;

  // "Solo se crea una conversación cuando hay al menos 1 mensaje" (pedido
  // explícito del usuario): un borrador sin mensajes no guarda nada.
  const [initialMessages] = useState(() => (activeConversation ? activeConversation.messages : []));

  // Picks ya presentados alguna vez (activos o ya resueltos) — un Set en un
  // ref, no un simple `pick.pickId !== activePick?.pickId`. Bug real
  // encontrado: comparar solo contra `activePick` actual arma un loop
  // infinito, porque `messages` no cambia hasta que la continuación
  // responde — apenas el efecto de abajo limpia `activePick` (para mandar
  // esa continuación), ESTE efecto vuelve a ver el mismo pick en el mismo
  // último mensaje y lo reactiva de nuevo, sin parar nunca. El Set recuerda
  // "ya lo procesé" para siempre, sin importar que `activePick` pase por
  // null en el medio — cada pick es de un solo uso de todos modos. Se
  // restaura desde el historial de la conversación activa para que un reload
  // (o un switch de conversación) no vuelva a disparar un pick ya resuelto.
  const handledPickIds = useRef<Set<string>>(new Set());
  handledPickIds.current = new Set(activeConversation?.handledPickIds ?? []);

  // Al cambiar de conversación a mitad de una respuesta, ese turno ya no se guarda al terminar.
  const skipFinishRef = useRef(false);
  const { messages, sendMessage, status, setMessages, stop } = useChat<ChatUIMessage>({
    transport,
    messages: initialMessages.length > 0 ? initialMessages : undefined,
    onFinish: ({ messages: finalMessages }) => {
      if (skipFinishRef.current) {
        skipFinishRef.current = false;
        return;
      }
      saveActiveTurn({
        messages: finalMessages as ChatUIMessage[],
        handledPickIds: [...handledPickIds.current],
        conversationId: conversacionDelTurno.current,
      });
    },
    onError: (error) => {
      toast.error(error instanceof Error ? error.message : 'No se pudo enviar el mensaje.');
    },
  });

  // Al pasar a OTRA conversación (click en Recientes o "Nueva conversación")
  // se carga su historial y se reinicia el estado de picks/botones. `useChat`
  // no se recrea — los mensajes se setean. Reacciona solo al `switchNonce`
  // (cambios iniciados por el usuario): cuando el turno en curso materializa
  // su propio borrador en una conversación (`saveActiveTurn`), NO debe resetear
  // nada — sería el mismo chat que ya está en pantalla. Corre ANTES del
  // efecto de picks de abajo (ambos se disparan con el mismo render), para
  // que ese efecto vea los picks ya vistos de la conversación recién abierta.
  const switchNonce = getConversationSwitchNonce();
  const lastSwitchNonceRef = useRef(switchNonce);
  useEffect(() => {
    if (lastSwitchNonceRef.current === switchNonce) return;
    lastSwitchNonceRef.current = switchNonce;
    if (status === 'submitted' || status === 'streaming') {
      // Se guarda lo que había en su conversación y se detiene, para no mezclar historiales.
      // Si la conversación del turno se acaba de borrar, no se recrea.
      const turnConversationId = conversacionDelTurno.current;
      if (turnConversationId && getConversationState().conversations.some((c) => c.id === turnConversationId)) {
        saveActiveTurn({ messages, handledPickIds: [...handledPickIds.current], conversationId: conversacionDelTurno.current });
      }
      skipFinishRef.current = true;
      void stop();
    }
    const current = getConversationState();
    const conversation = current.activeConversationId
      ? current.conversations.find((c) => c.id === current.activeConversationId)
      : undefined;
    handledPickIds.current = new Set(conversation?.handledPickIds ?? []);
    setActivePick(null);
    setMessages(conversation ? conversation.messages : []);
    followRef.current = true;
    // El formulario de una conversación nueva se lee desde arriba.
    if (!conversation) document.getElementById('chat-panel')?.scrollIntoView?.({ block: 'start' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [switchNonce]);

  // El historial se carga después del primer render (depende de la sesión): si la
  // conversación abierta llega más tarde, se muestra. Sin esto se veía vacía y el
  // siguiente mensaje pisaba su historial.
  useEffect(() => {
    if (!activeConversation?.messages.length) return;
    setMessages((current) => (current.length === 0 ? activeConversation.messages : current));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeConversation?.id, activeConversation?.messages.length]);

  // Apenas aparece un browser_request_manual_pick resuelto en el último
  // mensaje del asistente (y todavía no se procesó), lo registramos como
  // la selección activa — dispara el botón/polling de abajo.
  useEffect(() => {
    const lastMessage = messages[messages.length - 1];
    if (!lastMessage || lastMessage.role !== 'assistant') return;
    const pick = extractManualPickRequest(lastMessage.parts);
    if (pick && !handledPickIds.current.has(pick.pickId)) {
      handledPickIds.current.add(pick.pickId);
      setActivePick(pick);
      saveActiveTurn({
        messages,
        handledPickIds: [...handledPickIds.current],
        conversationId: conversacionDelTurno.current,
      });
      // En un chat nuevo ese guardado crea la conversación: el resto del turno va a
      // ella y no a una segunda copia en Recientes.
      if (conversacionDelTurno.current === null) conversacionDelTurno.current = getConversationState().activeConversationId;
    }
  }, [messages]);

  // Apenas el polling ve `fulfilled`, el chat retoma solo con lo que se
  // capturó en el sitio — la persona no tiene que volver a avisarle nada
  // acá. El mensaje de continuación nunca se muestra (`metadata.hidden`);
  // igual viaja al backend como parte del historial real de la conversación.
  useEffect(() => {
    if (!activePick || pickStatus.data?.status !== 'fulfilled') return;
    setActivePick(null);
    void sendMessage({
      // El resultado del pick viaja como TEXTO y la ruta rechaza >8000 chars:
        // sin recorte, una captura grande trababa la continuación con un 400
        // (auditoría 2026-09-19).
        text: `${PICK_CONTINUATION_PREFIX} Esto es lo que capturé: ${serializarPickRecortado(pickStatus.data.result)}`,
      metadata: { hidden: true, sentAt: Date.now() },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePick, pickStatus.data?.status]);

  // Si la selección venció o no se pudo consultar, deja de esperarse: el mensaje
  // ofrece pedirla de nuevo.
  useEffect(() => {
    if (activePick && (pickStatus.expired || pickStatus.isError)) setActivePick(null);
  }, [activePick, pickStatus.expired, pickStatus.isError]);

  const isBusy = status === 'submitted' || status === 'streaming';

  // Publicado todo lo de la conversación, queda cerrada hasta que se reabra.
  const catalog = useCatalog({ propertyAlias: activeProperty?.alias }, { enabled: !!activeProperty });
  const catalogRows = Array.isArray(catalog.data) ? catalog.data : [];
  const publishedEvents = catalogRows.filter((row) => row.status === 'active' && row.propertyAlias === activeProperty?.alias);
  const closed = !isBusy && isPublishedConversation(messages, catalogRows, activeConversation?.reopenedAt);

  // El historial se lee/escribe en la clave del usuario logueado (auditoría
  // 2026-09-19): al cambiar de cuenta, la UI no muestra el historial anterior.
  useEffect(() => {
    setConversationOwner(userId ?? null);
  }, [userId]);

  // La conversación del turno se fija cuando NO hay respuesta en camino: si el
  // usuario cambia de conversación mientras la IA responde, el turno se guarda en
  // la suya (auditoría 2026-09-19).
  useEffect(() => {
    if (!isBusy) conversacionDelTurno.current = activeConversationId;
  }, [activeConversationId, isBusy]);

  // La conversación sigue lo que va llegando, salvo que la persona haya subido a leer.
  const endRef = useRef<HTMLDivElement>(null);
  const followRef = useRef(true);
  useEffect(() => {
    const onScroll = (event: Event) => {
      const area = event.target instanceof HTMLElement ? event.target : null;
      if (!area || !endRef.current || !area.contains(endRef.current)) return;
      followRef.current = area.scrollHeight - area.scrollTop - area.clientHeight < 120;
    };
    document.addEventListener('scroll', onScroll, true);
    return () => document.removeEventListener('scroll', onScroll, true);
  }, []);
  useEffect(() => {
    if (followRef.current && messages.length > 0) endRef.current?.scrollIntoView?.({ block: 'end' });
  }, [messages, status]);

  /** Respuesta desde la caja de texto o desde una tarjeta de proceso. */
  function sendReply(reply: string) {
    const text = reply.trim();
    if (!text || isBusy) return;
    followRef.current = true;
    void sendMessage({ text, metadata: { sentAt: Date.now() } });
  }

  // «Corregir» desde Catálogo o Monitoreo (lib/chat-handoff.ts): el mensaje con
  // el contexto del evento se envía solo en la conversación nueva, recién
  // cuando la propiedad del evento ya está activa en el chat (si no, el modelo
  // no tendría acceso a ella).
  const [handoff, setHandoff] = useState<ChatHandoff | null>(null);
  useEffect(() => {
    setHandoff(consumeChatHandoff());
  }, []);
  useEffect(() => {
    if (!handoff || isBusy || !activeAliases.includes(handoff.propertyAlias)) return;
    setHandoff(null);
    sendReply(handoff.text);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handoff, isBusy, activeAliases.join(',')]);

  function handleSend() {
    if (!input.trim() || isBusy) return;
    sendReply(input);
    setInput('');
  }

  // Editar y reenviar un mensaje propio ya enviado (pedido explícito) — en
  // un diálogo, nunca en el lugar (la burbuja original quedaba adentro de un
  // wrapper que se achica a su contenido — "ml-auto" sin ancho propio — y el
  // textarea "w-full" no tenía contra qué resolver su 100%: bug real
  // encontrado, colapsaba al mínimo). El diálogo evita el problema de raíz
  // (ancho propio fijo, nunca heredado de la burbuja). Al reenviar, se trunca
  // el historial hasta ANTES de ese mensaje (con lo que le seguía, incluida
  // su respuesta vieja) y se manda el texto corregido como un mensaje nuevo,
  // mismo camino que cualquier otro envío.
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');

  function startEditing(message: ChatUIMessage) {
    if (isBusy) return;
    setEditingMessageId(message.id);
    setEditingText(messageText(message));
  }

  function cancelEditing() {
    setEditingMessageId(null);
    setEditingText('');
  }

  function handleResendEdit(messageId: string) {
    const text = editingText.trim();
    if (!text || isBusy) return;
    const index = messages.findIndex((message) => message.id === messageId);
    if (index === -1) return;
    setEditingMessageId(null);
    setEditingText('');
    setMessages(messages.slice(0, index));
    void sendMessage({ text, metadata: { sentAt: Date.now() } });
  }

  // El formulario guiado reemplaza TANTO el empty state como el composer de
  // abajo (nunca conviven dos formas de mandar el primer mensaje a la vez) y
  // es OBLIGATORIO en una conversación nueva: no hay forma de saltearlo al
  // chat libre (pedido explícito del usuario, 2026-09-18).
  const showFirstMessageForm = messages.length === 0 && activeConversationId === null;

  return (
    <section id="chat-panel" data-testid="chat-panel" className="relative flex flex-1 flex-col gap-3 p-6">
      {/* El header fijo alinea su título con el selector de espacio/organización. En escritorio suma la franja de ventana de Electron; el contenido reserva el alto equivalente para no quedar debajo del header.

          El borde conserva el alineamiento con el sidebar y deja libre el gutter del scrollbar. En mobile, `pl-16` deja libre el botón del menú (fixed left-3 top-3) para que no tape el título. */}
      <div className="chat-page-header fixed left-0 right-5 z-20 flex items-center justify-between gap-3 border-b border-border bg-background pl-16 pr-4 md:left-64 md:px-6">
        <h1 className="text-lg font-medium">Chat</h1>
        {/* En la web el selector vive en el menú; el escritorio lo tiene aquí. */}
        {isDesktopRuntime() && properties.length > 1 && (
          <div className="ml-auto flex flex-wrap justify-end gap-1" role="group" aria-label="Propiedades de esta conversación">
            {properties.map((property) => (
              <Button
                key={property.alias}
                type="button"
                size="sm"
                variant={activeAliases.includes(property.alias) ? 'default' : 'outline'}
                aria-pressed={activeAliases.includes(property.alias)}
                onClick={() => toggleProperty(property.alias)}
              >
                {property.alias}
              </Button>
            ))}
          </div>
        )}
        {!(isDesktopRuntime() && properties.length > 1) && activeAliases.length > 0 && (
          <Badge variant="primary" className="gap-1.5">
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary-subtle-foreground" aria-hidden="true" />
            Proyecto: <span className="font-medium">{activeAliases.join(', ')}</span>
          </Badge>
        )}
      </div>
      {/* Pedido explícito: "quita la UI de scroll vertical y solo deja el del navegador" — sin `overflow-y-auto` propio, el contenido crece en flujo normal y el scroll real lo maneja el contenedor de `app-shell.tsx` (el único con overflow-y-auto en toda la pantalla), como en el resto de las pantallas del producto. `pt-20` deja lugar para el header, que ahora es `fixed` (ver comentario de arriba) y no reserva espacio propio en el flujo. Centrado vertical solo cuando no hay mensajes reales (form guiado o EmptyState) — con mensajes reales, se alinean arriba como cualquier hilo de chat, nunca centrados. */}
      <div className={`flex flex-1 flex-col gap-3 pt-12 ${messages.length === 0 ? 'justify-center' : ''}`}>
        {/* max-w-3xl (48rem) + 30% (pedido explícito) = 62.4rem, redondeado a 62rem. */}
        <div className="mx-auto flex w-full max-w-[62rem] flex-1 flex-col gap-3">
        {showFirstMessageForm && (
          <div className="flex justify-end">
            <RepairEvent events={publishedEvents} onRepair={sendReply} />
          </div>
        )}
        {showFirstMessageForm ? (
          <ChatFirstMessageForm
            activeProperty={activeProperty}
            platformAlias={hubOf(placementPolicy, activeProperty?.alias ?? null)}
            onSubmit={(text, metadata) => void sendMessage({ text, metadata: { ...metadata, sentAt: Date.now() } })}
          />
        ) : (
          messages.length === 0 && (
            <EmptyState icon={Sparkles} message="¿Qué necesitas medir hoy? Cuéntame tu pedido." />
          )
        )}
        {messages
          .filter((message) => !message.metadata?.hidden)
          .map((message, index, visible) => {
            const pick = message.role === 'assistant' ? extractManualPickRequest(message.parts) : null;
            const isLast = index === visible.length - 1;
            const pickState: PickState = !pick
              ? 'stale'
              : activePick?.pickId === pick.pickId
                ? 'awaiting'
                : pickWasAnswered(messages, message.id)
                  ? 'received'
                  : 'stale';
            const card =
              message.role === 'assistant'
                ? buildProcessCard(message.parts, {
                    streaming: isBusy && isLast,
                    awaitingPick: !!pick && activePick?.pickId === pick.pickId,
                    stepTimes: message.metadata?.stepTimes,
                    pendingItems,
                    platforms,
                    userTexts: visible.filter((candidate) => candidate.role === 'user').map(messageText),
                    validatingId,
                    previousParts: visible.slice(0, index).flatMap((previous) => (previous.role === 'assistant' ? previous.parts : [])),
                  })
                : null;
            return (
              <ChatMessageItem
                key={message.id}
                message={message}
                card={card}
                pick={pick}
                pickState={pickState}
                actionable={isLast && !isBusy && !closed}
                isBusy={isBusy}
                userInitial={userInitial}
                onReply={sendReply}
                onValidate={validate}
                onEdit={startEditing}
              />
            );
          })}
        {status === 'submitted' && <ChatTypingIndicator userInitial={userInitial} />}
        </div>
      </div>
      {/* Dock del composer — pedido explícito ("quita la UI de scroll vertical y solo deja el del navegador"): ya no `absolute` (eso exigía calcular su propio ancho/inset a mano porque ignora el flujo normal) sino `sticky`, como hijo normal de la sección — se pega al fondo del contenedor con scroll real (`app-shell.tsx`) mientras haya contenido debajo, sin necesitar `overflow`/posicionamiento especial acá. Mismo `max-w-[62rem]` que el contenedor de mensajes (pedido explícito: "LA CAJA DE TEXTO DEBE OCUPAR DESDE DONDE EMPIEZA EL ICONO DEL IA HASTA QUE TERMINA EL ICONO MIO") — al ser un hijo de flujo normal ya no hace falta reproducir el inset de la `section` a mano, `mx-auto` alcanza. */}
      {!showFirstMessageForm && closed && (
        <ChatClosedBanner
          publishedEvents={publishedEvents}
          onReopen={() => activeConversationId && reopenConversation(activeConversationId)}
          onRepair={(request) => {
            if (activeConversationId) reopenConversation(activeConversationId);
            sendReply(request);
          }}
          onNewConversation={startNewConversation}
        />
      )}
      {!showFirstMessageForm && !closed && (
        <ChatComposer value={input} onChange={setInput} onSend={handleSend} onStop={stop} isBusy={isBusy} />
      )}
      <EditMessageDialog
        open={editingMessageId !== null}
        text={editingText}
        onTextChange={setEditingText}
        onClose={cancelEditing}
        onResend={() => editingMessageId && handleResendEdit(editingMessageId)}
      />
      <div ref={endRef} aria-hidden="true" />
    </section>
  );
}
