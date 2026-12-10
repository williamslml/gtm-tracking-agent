/**
 * El chat nunca debe mostrar JSON crudo ni intentos fallidos que el modelo
 * ya corrigió (REQUIREMENTS.md "② Chat") — bugs reales encontrados en la
 * auditoría de esta sesión, ver ui/lib/tool-summary.ts.
 *
 * `createChatTransport` (`lib/chat-transport.ts`) se mockea acá: ChatPanel
 * ya no habla con `api.post` directo (streaming real, ver ARCHITECTURE.md)
 * — el transporte falso deja simular exactamente los UIMessageChunk que
 * mandaría el backend, sin depender de la mecánica real de fetch/stream.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderWithQueryClient } from '../test-utils';
import { ChatPanel } from './chat-panel';
import { api } from '../lib/api-client';
import { createChatTransport } from '../lib/chat-transport';
import { useElementPickStatus } from '../hooks/use-element-pick';
import { CHAT_CONVERSATIONS_KEY, resetConversationStoreForTests } from '../lib/chat-conversations';
import { saveChatHandoff } from '../lib/chat-handoff';

vi.mock('../lib/api-client', () => ({ api: { post: vi.fn(), get: vi.fn(), put: vi.fn() } }));
vi.mock('../lib/chat-transport', () => ({
  createChatTransport: vi.fn(),
  trimChatHistory: (messages: readonly unknown[]) => [...messages],
}));

const mockSearchParams = vi.fn(() => new URLSearchParams());
vi.mock('next/navigation', () => ({
  useSearchParams: () => mockSearchParams(),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/',
}));

// Selección visual asistida (ARCHITECTURE.md) — se mockea el hook de
// polling directo (no el timing real de refetchInterval) para que estos
// tests sean deterministas; el hook en sí es un wrapper fino de useQuery,
// sin lógica propia que valga la pena reprobar acá.
vi.mock('../hooks/use-element-pick', () => ({ useElementPickStatus: vi.fn() }));

let sendMessages: ReturnType<typeof vi.fn>;

/**
 * Una conversación nueva arranca mostrando `ChatFirstMessageForm` (ver
 * chat-first-message-form.tsx), que es OBLIGATORIO desde 2026-09-18: no hay
 * control para saltearlo al chat libre. Estos tests prueban el composer
 * normal, así que arrancan en una **conversación existente** (estado real y
 * válido donde el composer sí se muestra): se siembra el store en
 * `localStorage` y se recarga en memoria, con el hilo vacío para no cambiar
 * las expectativas de "sin mensajes todavía".
 */
function startInExistingConversation() {
  const now = Date.now();
  const conversation = {
    id: 'conv-test',
    title: 'Conversación de prueba',
    messages: [],
    handledPickIds: [],
    createdAt: now,
    updatedAt: now,
  };
  localStorage.setItem(
    CHAT_CONVERSATIONS_KEY,
    JSON.stringify({ conversations: [conversation], activeConversationId: conversation.id })
  );
  resetConversationStoreForTests();
}

function streamFromChunks(chunks: unknown[]): ReadableStream<unknown> {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
}

function textChunks(text: string, id = 't1'): unknown[] {
  return [
    { type: 'text-start', id },
    { type: 'text-delta', id, delta: text },
    { type: 'text-end', id },
  ];
}

/** Todas las tools de este proyecto llegan como `dynamic-tool` (ver manual-pick-tool-result.ts). */
function toolChunks(toolName: string, output: unknown, toolCallId = 'c1'): unknown[] {
  return [
    { type: 'tool-input-available', toolCallId, toolName, input: {}, dynamic: true },
    { type: 'tool-output-available', toolCallId, output, dynamic: true },
  ];
}

function mcpResult(payload: unknown, isError = false): unknown {
  return { content: [{ type: 'text', text: JSON.stringify(payload) }], ...(isError ? { isError: true } : {}) };
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  // Borrador del formulario guiado (lib/chat-first-message-draft.ts) — sin
  // esto, lo que un test escribe en el formulario contamina el siguiente.
  sessionStorage.clear();
  // El store de conversaciones es un singleton de módulo — se recarga desde
  // un localStorage vacío para que cada test arranque como borrador nuevo.
  resetConversationStoreForTests();
  mockSearchParams.mockReturnValue(new URLSearchParams());
  // ChatPanel ahora usa useActiveProperties() (propiedades activas del
  // sidebar, ver workspace-picker.tsx) — sin este default, react-query
  // loguea "Query data cannot be undefined" en cada test que no lo pisa.
  vi.mocked(api.get).mockResolvedValue([]);
  vi.mocked(useElementPickStatus).mockReturnValue({ data: undefined } as ReturnType<typeof useElementPickStatus>);
  sendMessages = vi.fn();
  vi.mocked(createChatTransport).mockReturnValue({
    sendMessages,
    reconnectToStream: vi.fn().mockResolvedValue(null),
  } as unknown as ReturnType<typeof createChatTransport>);
});

describe('ChatPanel', () => {
  it('muestra el mensaje del usuario y la respuesta del asistente tras enviar', async () => {
    sendMessages.mockResolvedValue(streamFromChunks(textChunks('Listo, quedó registrado.')));
    const user = userEvent.setup();
    startInExistingConversation();
    renderWithQueryClient(<ChatPanel />);

    await user.type(screen.getByPlaceholderText(/Cuéntame qué elemento/), 'agrega un tag de GA4');
    await user.click(screen.getByRole('button', { name: 'Enviar' }));

    expect(screen.getByText('agrega un tag de GA4')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('Listo, quedó registrado.')).toBeInTheDocument());
  });

  it('traduce las tool calls exitosas a líneas de acción, nunca JSON crudo', async () => {
    sendMessages.mockResolvedValue(
      streamFromChunks([
        ...toolChunks('gtm_create_tag', mcpResult({ name: '[Agent] GA4 - generate_lead' })),
        ...textChunks('Creé el tag.'),
      ])
    );
    const user = userEvent.setup();
    startInExistingConversation();
    renderWithQueryClient(<ChatPanel />);

    await user.type(screen.getByPlaceholderText(/Cuéntame qué elemento/), 'agrega un tag');
    await user.click(screen.getByRole('button', { name: 'Enviar' }));

    // La línea de acción es "· {texto}" en nodos de texto separados (ver
    // chat-panel.tsx) — getByText exige coincidencia exacta por defecto,
    // así que acá hace falta una regex parcial.
    // Las líneas de acción se abren al pulsar la etapa.
    (await screen.findByRole('button', { name: /Configuración del seguimiento/ })).click();
    await waitFor(() => expect(screen.getByText(/Creó el seguimiento: "\[Agent\] GA4 - generate_lead"/)).toBeInTheDocument());
  });

  it('filtra del resumen los intentos que el modelo reintentó y corrigió (isError)', async () => {
    sendMessages.mockResolvedValue(
      streamFromChunks([
        ...toolChunks('gtm_create_tag', mcpResult('selector no encontrado', true), 'c1'),
        ...toolChunks('gtm_create_tag', mcpResult({ name: 'GA4 OK' }), 'c2'),
        ...textChunks('Listo.'),
      ])
    );
    const user = userEvent.setup();
    startInExistingConversation();
    renderWithQueryClient(<ChatPanel />);

    await user.type(screen.getByPlaceholderText(/Cuéntame qué elemento/), 'agrega un tag');
    await user.click(screen.getByRole('button', { name: 'Enviar' }));

    // Las líneas de acción se abren al pulsar la etapa.
    (await screen.findByRole('button', { name: /Configuración del seguimiento/ })).click();
    await waitFor(() => expect(screen.getByText(/Creó el seguimiento: "GA4 OK"/)).toBeInTheDocument());
    expect(screen.queryAllByText(/Creó el seguimiento/).length).toBe(1);
  });

  it('muestra "Escribiendo…" mientras espera que arranque la respuesta del backend', async () => {
    let resolveStream: (stream: ReadableStream<unknown>) => void = () => {};
    sendMessages.mockReturnValue(
      new Promise((resolve) => {
        resolveStream = resolve;
      })
    );
    const user = userEvent.setup();
    startInExistingConversation();
    renderWithQueryClient(<ChatPanel />);

    await user.type(screen.getByPlaceholderText(/Cuéntame qué elemento/), 'hola');
    await user.click(screen.getByRole('button', { name: 'Enviar' }));

    await waitFor(() => expect(screen.getByText('Escribiendo…')).toBeInTheDocument());
    resolveStream(streamFromChunks(textChunks('¡Hola!')));
    await waitFor(() => expect(screen.queryByText('Escribiendo…')).not.toBeInTheDocument());
  });

  it('el primer turno crea la conversación en Recientes con el primer mensaje como título (el botón vive en el sidebar, no en el panel)', async () => {
    expect(screen.queryByRole('button', { name: 'Nueva conversación' })).not.toBeInTheDocument();

    // El stream del mock cierra con el parte `finish` (mismo que el backend
    // real) para que useChat dispare onFinish y el panel persista el turno.
    sendMessages.mockResolvedValue(streamFromChunks([...textChunks('Listo, quedó registrado.'), { type: 'finish' }]));
    const user = userEvent.setup();
    // Una conversación NUEVA arranca con el formulario guiado (obligatorio),
    // así que el primer turno se manda completándolo.
    renderWithQueryClient(<ChatPanel />);

    await user.type(await screen.findByLabelText('Trigger'), 'El botón Comprar');
    await user.type(screen.getByLabelText('Página'), 'ejemplo.com/');
    await user.click(screen.getByLabelText('Interacción'));
    await user.click(screen.getByRole('checkbox', { name: 'Un clic' }));
    await user.click(screen.getByRole('button', { name: 'Enviar' }));

    await waitFor(() => expect(screen.getByText('Listo, quedó registrado.')).toBeInTheDocument());

    // El turno terminado quedó persistido como una sola conversación nueva,
    // con el mensaje compuesto como título.
    const stored = JSON.parse(localStorage.getItem(CHAT_CONVERSATIONS_KEY)!) as {
      conversations: Array<{ title: string; messages: unknown[]; updatedAt: number }>;
    };
    expect(stored.conversations).toHaveLength(1);
    expect(stored.conversations[0]!.title).toBe('El botón Comprar. Está en https://ejemplo.com/.');
    expect(stored.conversations[0]!.messages).toHaveLength(2);

    // Ningún borrador fantasma en el storage del formato viejo.
    expect(localStorage.getItem('general-chat-history')).toBeNull();
  });
});

/**
 * Botón "Detener" (pedido explícito) — a la izquierda de "Enviar" en la caja
 * de texto, visible solo mientras la IA está pensando/escribiendo. Usa
 * `stop()` de `useChat` real (no mockeado acá, solo el transporte) — el
 * mock de `sendMessages` escucha el `abortSignal` igual que el transporte
 * real (`fetch(..., { signal: abortSignal })` en chat-transport.ts), para
 * que el abort dispare la misma transición de estado que en producción.
 * Pedido explícito adicional: "ambos no deben convivir al mismo tiempo" — es
 * UN botón que cambia, nunca los dos lado a lado.
 */
describe('ChatPanel — botón "Detener"', () => {
  it('no aparece en reposo, aparece mientras se espera la respuesta (reemplazando a "Enviar", nunca junto a él), y desaparece al detener', async () => {
    let rejectOnAbort: (() => void) | undefined;
    sendMessages.mockImplementation(
      ({ abortSignal }: { abortSignal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          rejectOnAbort = () => reject(new DOMException('Aborted', 'AbortError'));
          abortSignal.addEventListener('abort', () => rejectOnAbort?.());
        })
    );
    const user = userEvent.setup();
    startInExistingConversation();
    renderWithQueryClient(<ChatPanel />);

    expect(screen.queryByRole('button', { name: 'Detener' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Enviar' })).toBeInTheDocument();

    await user.type(screen.getByPlaceholderText(/Cuéntame qué elemento/), 'hola');
    await user.click(screen.getByRole('button', { name: 'Enviar' }));

    const stopButton = await screen.findByRole('button', { name: 'Detener' });
    // Mientras está "Detener", "Enviar" no convive con él — es un solo botón que cambió, no dos.
    expect(screen.queryByRole('button', { name: 'Enviar' })).not.toBeInTheDocument();
    await user.click(stopButton);

    await waitFor(() => expect(screen.queryByRole('button', { name: 'Detener' })).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Enviar' })).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Cuéntame qué elemento/)).not.toBeDisabled();
  });
});

/**
 * "Editar" en un mensaje propio (pedido explícito) — abre un diálogo (no
 * en el lugar: el wrapper de la burbuja, "ml-auto" sin ancho propio, se
 * achicaba al mínimo del navegador porque el textarea "w-full" no tenía
 * contra qué resolver su 100% — bug real, corregido pasando a diálogo, que
 * trae su propio ancho fijo). Corrige el texto y lo reenvía, truncando lo
 * que le seguía (incluida su respuesta vieja) igual que editar un mensaje
 * en cualquier chat.
 */
describe('ChatPanel — editar y reenviar un mensaje propio (en un diálogo)', () => {
  it('nunca aparece en un mensaje del asistente', async () => {
    sendMessages.mockResolvedValue(streamFromChunks(textChunks('Respuesta del asistente.')));
    const user = userEvent.setup();
    startInExistingConversation();
    renderWithQueryClient(<ChatPanel />);

    await user.type(screen.getByPlaceholderText(/Cuéntame qué elemento/), 'hola');
    await user.click(screen.getByRole('button', { name: 'Enviar' }));

    await waitFor(() => expect(screen.getByText('Respuesta del asistente.')).toBeInTheDocument());
    expect(screen.getAllByRole('button', { name: 'Editar' })).toHaveLength(1);
  });

  it('clickear "Editar" abre un diálogo con el texto actual precargado', async () => {
    sendMessages.mockResolvedValue(streamFromChunks(textChunks('Respuesta.')));
    const user = userEvent.setup();
    startInExistingConversation();
    renderWithQueryClient(<ChatPanel />);

    await user.type(screen.getByPlaceholderText(/Cuéntame qué elemento/), 'texto original');
    await user.click(screen.getByRole('button', { name: 'Enviar' }));
    await waitFor(() => expect(screen.getByText('Respuesta.')).toBeInTheDocument());

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Editar' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Editar mensaje')).toBeInTheDocument();
    expect(within(dialog).getByDisplayValue('texto original')).toBeInTheDocument();
  });

  it('editar y reenviar trunca lo que seguía (incluida la respuesta vieja), manda el texto corregido y cierra el diálogo', async () => {
    sendMessages
      .mockResolvedValueOnce(streamFromChunks(textChunks('Primera respuesta.')))
      .mockResolvedValueOnce(streamFromChunks(textChunks('Segunda respuesta, ya corregida.')));
    const user = userEvent.setup();
    startInExistingConversation();
    renderWithQueryClient(<ChatPanel />);

    await user.type(screen.getByPlaceholderText(/Cuéntame qué elemento/), 'texto con un error');
    await user.click(screen.getByRole('button', { name: 'Enviar' }));
    await waitFor(() => expect(screen.getByText('Primera respuesta.')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'Editar' }));
    const dialog = await screen.findByRole('dialog');
    const editTextarea = within(dialog).getByDisplayValue('texto con un error');
    await user.clear(editTextarea);
    await user.type(editTextarea, 'texto corregido');
    await user.click(within(dialog).getByRole('button', { name: 'Guardar y reenviar' }));

    await waitFor(() => expect(screen.getByText('Segunda respuesta, ya corregida.')).toBeInTheDocument());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText('texto con un error')).not.toBeInTheDocument();
    expect(screen.queryByText('Primera respuesta.')).not.toBeInTheDocument();
    expect(screen.getByText('texto corregido')).toBeInTheDocument();

    expect(sendMessages).toHaveBeenCalledTimes(2);
    const secondCallArgs = sendMessages.mock.calls[1]![0] as {
      messages: Array<{ parts: Array<{ type: string; text?: string }> }>;
    };
    expect(secondCallArgs.messages).toHaveLength(1);
    expect(secondCallArgs.messages[0]!.parts[0]!.text).toBe('texto corregido');
  });

  it('cerrar con la X descarta la edición sin mandar nada (sin botón "Cancelar" redundante)', async () => {
    sendMessages.mockResolvedValue(streamFromChunks(textChunks('Respuesta.')));
    const user = userEvent.setup();
    startInExistingConversation();
    renderWithQueryClient(<ChatPanel />);

    await user.type(screen.getByPlaceholderText(/Cuéntame qué elemento/), 'texto original');
    await user.click(screen.getByRole('button', { name: 'Enviar' }));
    await waitFor(() => expect(screen.getByText('Respuesta.')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'Editar' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByDisplayValue('texto original'), ' con un agregado');
    expect(within(dialog).queryByRole('button', { name: 'Cancelar' })).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Cerrar' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText('texto original')).toBeInTheDocument();
    expect(sendMessages).toHaveBeenCalledTimes(1);
  });

  it('cerrar con Escape descarta la edición sin mandar nada, igual que la X', async () => {
    sendMessages.mockResolvedValue(streamFromChunks(textChunks('Respuesta.')));
    const user = userEvent.setup();
    startInExistingConversation();
    renderWithQueryClient(<ChatPanel />);

    await user.type(screen.getByPlaceholderText(/Cuéntame qué elemento/), 'texto original');
    await user.click(screen.getByRole('button', { name: 'Enviar' }));
    await waitFor(() => expect(screen.getByText('Respuesta.')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'Editar' }));
    await screen.findByRole('dialog');
    await user.keyboard('{Escape}');

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(sendMessages).toHaveBeenCalledTimes(1);
  });
});

/**
 * Hora de envío bajo cada burbuja (pedido explícito). Para el usuario la
 * pone el propio cliente al mandar (chat-panel.tsx); para el asistente la
 * manda el backend en un chunk `message-metadata` (apps/backend/src/ai/chat.ts).
 */
describe('ChatPanel — hora de envío de cada mensaje', () => {
  function formattedTime(epochMs: number): string {
    return new Date(epochMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  it('un mensaje propio muestra la hora en la que se mandó', async () => {
    const fixedNow = new Date('2026-09-15T10:30:00').getTime();
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(fixedNow);
    sendMessages.mockResolvedValue(streamFromChunks(textChunks('Respuesta.')));
    const user = userEvent.setup();
    startInExistingConversation();
    renderWithQueryClient(<ChatPanel />);

    await user.type(screen.getByPlaceholderText(/Cuéntame qué elemento/), 'hola');
    await user.click(screen.getByRole('button', { name: 'Enviar' }));

    expect(await screen.findByText(formattedTime(fixedNow))).toBeInTheDocument();
    nowSpy.mockRestore();
  });

  it('un mensaje del asistente muestra la hora que mandó el backend en el chunk message-metadata', async () => {
    const sentAt = new Date('2026-09-15T10:31:00').getTime();
    sendMessages.mockResolvedValue(
      streamFromChunks([{ type: 'message-metadata', messageMetadata: { sentAt } }, ...textChunks('Respuesta.')])
    );
    const user = userEvent.setup();
    startInExistingConversation();
    renderWithQueryClient(<ChatPanel />);

    await user.type(screen.getByPlaceholderText(/Cuéntame qué elemento/), 'hola');
    await user.click(screen.getByRole('button', { name: 'Enviar' }));

    await waitFor(() => expect(screen.getByText('Respuesta.')).toBeInTheDocument());
    expect(screen.getByText(formattedTime(sentAt))).toBeInTheDocument();
  });
});

/**
 * Selección visual asistida (ARCHITECTURE.md, junto a QA manual) — plan B
 * cuando browser_find_element/Preview 1 se bloquean. El resultado de
 * browser_request_manual_pick nunca se muestra como la línea de resumen
 * genérica (tool-summary.ts): se renderiza como un botón real.
 */
describe('ChatPanel — selección visual asistida (browser_request_manual_pick)', () => {
  function manualPickChunks(pickId = 'pick-1', link = 'https://ejemplo.com/?tracker_pick=pick-1'): unknown[] {
    return toolChunks('browser_request_manual_pick', mcpResult({ pickId, link }));
  }

  it('muestra un botón "Abrir selector en el sitio" (nunca la línea de resumen genérica), y el click abre el link', async () => {
    sendMessages.mockResolvedValue(
      streamFromChunks([
        ...manualPickChunks(),
        ...textChunks('El sitio bloqueó la búsqueda automática — abre este link para elegirlo tú mismo.'),
      ])
    );
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);
    const user = userEvent.setup();
    startInExistingConversation();
    renderWithQueryClient(<ChatPanel />);

    await user.type(screen.getByPlaceholderText(/Cuéntame qué elemento/), 'trackea el CTA del header');
    await user.click(screen.getByRole('button', { name: 'Enviar' }));

    const openButton = await screen.findByRole('button', { name: 'Abrir selector en el sitio' });
    expect(screen.getByText('Esperando tu selección en el sitio…')).toBeInTheDocument();
    expect(screen.queryByText(/Hizo una acción interna/)).not.toBeInTheDocument();

    await user.click(openButton);
    expect(openSpy).toHaveBeenCalledWith('https://ejemplo.com/?tracker_pick=pick-1', '_blank', 'noopener,noreferrer');
    openSpy.mockRestore();
  });

  it('apenas el polling ve "fulfilled", retoma la conversación solo (sin que la persona escriba nada) y deja de mostrar el botón', async () => {
    sendMessages
      .mockResolvedValueOnce(streamFromChunks([...manualPickChunks(), ...textChunks('Bloqueado — abre este link.')]))
      .mockResolvedValueOnce(streamFromChunks(textChunks('Listo, ya configuré el tag con lo que elegiste.')));
    vi.mocked(useElementPickStatus).mockReturnValue({ data: undefined } as ReturnType<typeof useElementPickStatus>);
    const user = userEvent.setup();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    startInExistingConversation();
    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <ChatPanel />
      </QueryClientProvider>
    );

    await user.type(screen.getByPlaceholderText(/Cuéntame qué elemento/), 'trackea el CTA del header');
    await user.click(screen.getByRole('button', { name: 'Enviar' }));
    await screen.findByRole('button', { name: 'Abrir selector en el sitio' });

    // El polling (mockeado) ve que ya se resolvió — rerender con el MISMO
    // queryClient/árbol para que React reutilice el fiber de ChatPanelInner
    // (y conserve el estado interno de useChat/activePick), no uno nuevo.
    vi.mocked(useElementPickStatus).mockReturnValue({
      data: { status: 'fulfilled', result: { section: { tagName: 'header' } } },
    } as ReturnType<typeof useElementPickStatus>);
    rerender(
      <QueryClientProvider client={queryClient}>
        <ChatPanel />
      </QueryClientProvider>
    );

    await waitFor(() =>
      expect(screen.getByText('Listo, ya configuré el tag con lo que elegiste.')).toBeInTheDocument()
    );
    expect(screen.queryByRole('button', { name: 'Abrir selector en el sitio' })).not.toBeInTheDocument();
    expect(screen.getByText('Selección recibida.')).toBeInTheDocument();
    // El mensaje de continuación (con lo capturado) nunca se muestra en el transcript.
    expect(screen.queryByText(/Ya hice la selección en el sitio/)).not.toBeInTheDocument();

    // El segundo sendMessages llevó la captura como parte del historial
    // (mensaje oculto, metadata.hidden), para que el modelo la use.
    await waitFor(() => expect(sendMessages).toHaveBeenCalledTimes(2));
    const [[secondCallArgs]] = [sendMessages.mock.calls[1]!];
    const lastMessage = secondCallArgs.messages[secondCallArgs.messages.length - 1];
    expect(lastMessage.metadata).toEqual({ hidden: true, sentAt: expect.any(Number) });
    expect(lastMessage.parts[0].text).toContain('"tagName":"header"');
  });
});

/**
 * Formulario guiado del primer mensaje (chat-first-message-form.tsx) — acá
 * solo se prueba el WIRING con ChatPanel (cuándo se muestra, que no se pueda
 * saltear, que el submit llegue a sendMessage). El contenido y comportamiento
 * interno del formulario tiene su propio test file.
 */
describe('ChatPanel — formulario guiado del primer mensaje', () => {
  it('una conversación nueva sin mensajes muestra el formulario en vez del textarea', async () => {
    renderWithQueryClient(<ChatPanel />);

    expect(await screen.findByTestId('chat-first-message-form')).toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/Cuéntame qué elemento/)).not.toBeInTheDocument();
  });

  it('el formulario es obligatorio: no hay ningún control para pasar al chat libre', async () => {
    renderWithQueryClient(<ChatPanel />);

    await screen.findByTestId('chat-first-message-form');
    expect(screen.queryByRole('button', { name: 'Prefiero escribir directamente' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Volver al formulario guiado' })).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/Cuéntame qué elemento/)).not.toBeInTheDocument();
  });

  it('en una conversación existente se muestra el textarea y el formulario no vuelve', async () => {
    startInExistingConversation();
    renderWithQueryClient(<ChatPanel />);

    expect(screen.queryByTestId('chat-first-message-form')).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Cuéntame qué elemento/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Volver al formulario guiado' })).not.toBeInTheDocument();
  });

  it('el submit del formulario manda el mensaje compuesto por el mismo sendMessage de siempre, y el formulario desaparece', async () => {
    sendMessages.mockResolvedValue(streamFromChunks(textChunks('Listo.')));
    const user = userEvent.setup();
    renderWithQueryClient(<ChatPanel />);

    await user.type(await screen.findByLabelText('Trigger'), 'El botón Comprar cuando le hacen clic');
    await user.type(screen.getByLabelText('Página'), 'https://ejemplo.com/');
    await user.click(screen.getByLabelText('Interacción'));
    await user.click(screen.getByRole('checkbox', { name: 'No estoy seguro' }));
    await user.click(screen.getByRole('button', { name: 'Enviar' }));

    await waitFor(() => expect(screen.queryByTestId('chat-first-message-form')).not.toBeInTheDocument());
    expect(screen.getByText(/El botón Comprar cuando le hacen clic/)).toBeInTheDocument();
  });
});

/**
 * Sobre qué propiedad(es) trabaja el chat ya no se elige acá (gap real
 * cerrado distinto: antes el chat tenía su propio selector con checkboxes;
 * ahora la elección es única y vive en el sidebar, ver
 * workspace-picker.tsx/use-active-properties.ts) — esto solo prueba que
 * ChatPanel lee y muestra ese estado compartido, y se lo pasa al transporte
 * del chat. El gate técnico real sigue en el backend
 * (restrictToolsToAccessibleProperties, apps/backend/src/ai/chat.ts).
 */
describe('ChatPanel — propiedades activas (compartidas con el sidebar)', () => {
  const twoProperties = [
    {
      alias: 'sitio-web',
      accountId: 'a',
      containerId: 'c1',
      credentialsRef: 'r',
      activeWorkspaceId: null,
      qaEnvironmentId: null,
      organizationId: null,
    },
    {
      alias: 'landing-promo',
      accountId: 'a',
      containerId: 'c2',
      credentialsRef: 'r',
      activeWorkspaceId: null,
      qaEnvironmentId: null,
      organizationId: null,
    },
  ];

  it('con 1 sola propiedad conectada, se auto-selecciona sin fricción y el input queda habilitado', async () => {
    vi.mocked(api.get).mockResolvedValue([twoProperties[0]]);
    startInExistingConversation();
    renderWithQueryClient(<ChatPanel />);

    await waitFor(() => expect(screen.getByText(/Proyecto:/)).toBeInTheDocument());
    expect(screen.getByText('sitio-web')).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/Cuéntame qué elemento/)).not.toBeDisabled();
  });

  it('con 2 propiedades marcadas activas desde el sidebar (?properties=), las muestra y nunca bloquea el input', async () => {
    mockSearchParams.mockReturnValue(new URLSearchParams('properties=sitio-web,landing-promo'));
    vi.mocked(api.get).mockResolvedValue(twoProperties);
    startInExistingConversation();
    renderWithQueryClient(<ChatPanel />);

    await waitFor(() => expect(screen.getByText('sitio-web, landing-promo')).toBeInTheDocument());
    expect(screen.getByPlaceholderText(/Cuéntame qué elemento/)).not.toBeDisabled();
  });

  it('le pasa TODAS las propiedades activas al transporte del chat', async () => {
    mockSearchParams.mockReturnValue(new URLSearchParams('properties=sitio-web,landing-promo'));
    vi.mocked(api.get).mockResolvedValue(twoProperties);
    renderWithQueryClient(<ChatPanel />);

    await waitFor(() => expect(screen.getByText('sitio-web, landing-promo')).toBeInTheDocument());

    // chat-transport.ts arma el body real a partir de estas 2 funciones (ver
    // su propio comentario: identidad estable, siempre lee valores frescos)
    // — alcanza con confirmar que ChatPanel se las pasa correctamente.
    const [, getActivePropertyAliases] = vi.mocked(createChatTransport).mock.calls[0]!;
    expect(getActivePropertyAliases()).toEqual(['sitio-web', 'landing-promo']);
  });

  describe('«Corregir» desde Catálogo o Monitoreo', () => {
    it('envía solo el mensaje con el contexto del evento, recién con la propiedad activa, y una sola vez', async () => {
      sendMessages.mockResolvedValue(streamFromChunks(textChunks('Reviso el evento.')));
      mockSearchParams.mockReturnValue(new URLSearchParams('properties=sitio-web'));
      vi.mocked(api.get).mockResolvedValue(twoProperties);
      saveChatHandoff({ text: 'Necesito corregir un evento publicado. No publiques.', propertyAlias: 'sitio-web' });
      renderWithQueryClient(<ChatPanel />);

      await waitFor(() => expect(sendMessages).toHaveBeenCalledTimes(1));
      const [args] = sendMessages.mock.calls[0]! as [{ messages: Array<{ parts: Array<{ text?: string }> }> }];
      expect(args.messages.at(-1)!.parts[0]!.text).toBe('Necesito corregir un evento publicado. No publiques.');
      const [, getActivePropertyAliases] = vi.mocked(createChatTransport).mock.calls[0]!;
      expect(getActivePropertyAliases()).toContain('sitio-web');
      // Se consumió: no queda nada para un segundo envío.
      expect(sessionStorage.getItem('chat-pending-handoff')).toBeNull();
      await waitFor(() => expect(screen.getByText('Reviso el evento.')).toBeInTheDocument());
      expect(sendMessages).toHaveBeenCalledTimes(1);
    });
  });
});
