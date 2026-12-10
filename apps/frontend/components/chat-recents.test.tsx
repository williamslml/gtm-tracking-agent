/**
 * Sidebar "Recientes" (ver components/chat-recents.tsx): lista todas las
 * conversaciones creadas, con el menú de 3 puntitos para renombrar/eliminar
 * (pedido explícito, 2026-09-15). El estado sale del store de conversaciones
 * (lib/chat-conversations.ts) — se siembra con las acciones reales del mismo
 * store para que el test ejercite las dos vías (listado y mutación).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ChatRecents } from './chat-recents';
import {
  deleteConversation,
  getConversationState,
  resetConversationStoreForTests,
  saveActiveTurn,
  startNewConversation,
} from '../lib/chat-conversations';
import type { ChatUIMessage } from '../lib/chat-transport';

function message(role: 'user' | 'assistant', text: string): ChatUIMessage {
  return { id: `${role}-${text}`, role, parts: [{ type: 'text', text }] } as unknown as ChatUIMessage;
}

function turn(firstMessage: string) {
  return { messages: [message('user', firstMessage), message('assistant', 'Listo.')], handledPickIds: [] };
}

/** Crea dos conversaciones (la más reciente queda activa) y devuelve sus ids. */
function seedTwoConversations(): { first: string; second: string } {
  saveActiveTurn(turn('Primera'));
  const first = getConversationState().conversations[0]!.id;
  startNewConversation();
  saveActiveTurn(turn('Segunda'));
  const second = getConversationState().conversations[0]!.id;
  return { first, second };
}

beforeEach(() => {
  localStorage.clear();
  resetConversationStoreForTests();
});

describe('ChatRecents', () => {
  it('sin conversaciones creadas muestra el estado vacío', () => {
    render(<ChatRecents pathname="/" onOpenConversation={vi.fn()} />);
    expect(screen.getByText('Sin conversaciones todavía.')).toBeInTheDocument();
  });

  it('lista las conversaciones por más reciente y marca la activa cuando pathname es "/"', () => {
    seedTwoConversations();
    render(<ChatRecents pathname="/" onOpenConversation={vi.fn()} />);

    const rows = screen.getAllByRole('listitem');
    // updatedAt de "Segunda" > "Primera" → Segunda primero.
    const titles = rows.map((row) => row.textContent);
    expect(titles).toEqual(['Segunda', 'Primera']);
    expect(screen.getByRole('button', { name: 'Segunda' })).toHaveClass('font-medium');
  });

  it('sin pathname de chat, ninguna fila se marca como activa', () => {
    const { second } = seedTwoConversations();
    // Activa en el store (la más reciente) pero la pantalla no es el chat.
    render(<ChatRecents pathname="/pendientes" onOpenConversation={vi.fn()} />);

    expect(screen.getByRole('button', { name: 'Primera' })).not.toHaveClass('font-medium');
    expect(screen.getByRole('button', { name: 'Segunda' })).not.toHaveClass('font-medium');
    expect(getConversationState().activeConversationId).toBe(second);
  });

  it('el click en una fila abre esa conversación vía onOpenConversation', async () => {
    const { first, second } = seedTwoConversations();
    const user = userEvent.setup();
    const onOpenConversation = vi.fn();
    render(<ChatRecents pathname="/" onOpenConversation={onOpenConversation} />);

    await user.click(screen.getByRole('button', { name: 'Primera' }));
    expect(onOpenConversation).toHaveBeenCalledWith(first);

    await user.click(screen.getByRole('button', { name: 'Segunda' }));
    expect(onOpenConversation).toHaveBeenCalledWith(second);
  });

  it('el menú de 3 puntitos ofrece Renombrar y Eliminar', async () => {
    seedTwoConversations();
    const user = userEvent.setup();
    render(<ChatRecents pathname="/" onOpenConversation={vi.fn()} />);

    await user.click(screen.getByLabelText('Opciones de la conversación Primera'));
    expect(screen.getByRole('button', { name: 'Renombrar' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Eliminar' })).toBeInTheDocument();
  });

  it('renombrar desde el diálogo actualiza el título en la lista y en el store', async () => {
    seedTwoConversations();
    const user = userEvent.setup();
    render(<ChatRecents pathname="/" onOpenConversation={vi.fn()} />);

    await user.click(screen.getByLabelText('Opciones de la conversación Primera'));
    await user.click(screen.getByRole('button', { name: 'Renombrar' }));

    const dialog = screen.getByRole('dialog');
    const input = within(dialog).getByLabelText('Nombre de la conversación');
    expect(input).toHaveValue('Primera');

    await user.clear(input);
    await user.type(input, 'Configuración de la landing');
    await user.click(within(dialog).getByRole('button', { name: 'Guardar' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Configuración de la landing' })).toBeInTheDocument();
    expect(screen.queryByText('Primera')).not.toBeInTheDocument();
    const stored = getConversationState().conversations.find((c) => c.title === 'Configuración de la landing');
    expect(stored).toBeDefined();
  });

  it('eliminar desde el diálogo de confirmación borra la conversación; si era la activa, queda un borrador', async () => {
    const { second } = seedTwoConversations();
    const user = userEvent.setup();
    render(<ChatRecents pathname="/" onOpenConversation={vi.fn()} />);

    await user.click(screen.getByLabelText('Opciones de la conversación Segunda'));
    await user.click(screen.getByRole('button', { name: 'Eliminar' }));

    const alert = await screen.findByRole('alertdialog');
    expect(within(alert).getByText('¿Eliminar esta conversación?')).toBeInTheDocument();
    expect(within(alert).getByText(/"Segunda" se borrará de Recientes/)).toBeInTheDocument();

    await user.click(within(alert).getByRole('button', { name: 'Eliminar' }));

    await waitFor(() => expect(screen.queryByText('Segunda')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Primera' })).toBeInTheDocument();
    const state = getConversationState();
    expect(state.conversations.map((c) => c.id)).toEqual([expect.not.stringContaining(second)]);
    expect(state.activeConversationId).toBeNull();
  });

  it('"Eliminar" desde el popover no borra nada hasta confirmar en el diálogo', async () => {
    const { second } = seedTwoConversations();
    const user = userEvent.setup();
    render(<ChatRecents pathname="/" onOpenConversation={vi.fn()} />);

    await user.click(screen.getByLabelText('Opciones de la conversación Segunda'));
    await user.click(screen.getByRole('button', { name: 'Eliminar' }));
    expect(getConversationState().conversations.map((c) => c.id)).toContain(second);

    // Cancelar mantiene todo.
    const alert = await screen.findByRole('alertdialog');
    await user.click(within(alert).getByRole('button', { name: 'Cancelar' }));
    expect(getConversationState().conversations.map((c) => c.id)).toContain(second);
  });

  it('eliminar vía store (sin pasar por la UI) actualiza la lista', async () => {
    const { first } = seedTwoConversations();
    deleteConversation(first);
    render(<ChatRecents pathname="/" onOpenConversation={vi.fn()} />);

    expect(screen.queryByText('Primera')).not.toBeInTheDocument();
    expect(screen.getByText('Segunda')).toBeInTheDocument();
  });
});