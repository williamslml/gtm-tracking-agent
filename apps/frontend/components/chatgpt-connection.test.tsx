import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), delete: vi.fn() }));
vi.mock('../lib/api-client', () => ({ api }));

import { ChatGptConnection } from './chatgpt-connection';

const renderIt = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ChatGptConnection />
    </QueryClientProvider>
  );

let open: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.resetAllMocks();
  open = vi.spyOn(window, 'open').mockReturnValue(null);
});
afterEach(() => open.mockRestore());

describe('ChatGptConnection', () => {
  it('abre la autorización oficial al continuar con ChatGPT', async () => {
    api.get.mockResolvedValue({ connected: false, email: null });
    api.post.mockResolvedValue({ authorizationUrl: 'https://auth.openai.com/api/accounts/authorize?x=1' });
    renderIt();
    await userEvent.click(await screen.findByRole('button', { name: 'Continuar con ChatGPT' }));
    expect(api.post).toHaveBeenCalledWith('/chatgpt/connect');
    expect(open).toHaveBeenCalledWith('https://auth.openai.com/api/accounts/authorize?x=1', '_blank', 'noopener');
  });

  it('explica las condiciones del plan antes de conectar y dónde pedir acceso', async () => {
    api.get.mockResolvedValue({ connected: false, email: null });
    renderIt();
    expect(await screen.findByText(/se comparte entre todas las\s+aplicaciones conectadas/)).toBeVisible();
    expect(screen.getByText(/guarda cifrado en este equipo/)).toBeVisible();
    expect(screen.getByRole('link', { name: 'Ver cómo pedir acceso' })).toHaveAttribute(
      'href',
      'https://developers.openai.com/siwc/request-client-id'
    );
  });

  it('muestra la cuenta conectada y permite desconectar', async () => {
    api.get.mockImplementation(async (path: string) =>
      path === '/chatgpt/status' ? { connected: true, email: 'persona@example.com' } : { models: [{ id: 'a', name: 'Modelo A' }] }
    );
    api.delete.mockResolvedValue(undefined);
    renderIt();
    expect(await screen.findByText('ChatGPT conectado con persona@example.com.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Usar este modelo' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Desconectar ChatGPT' }));
    expect(api.delete).toHaveBeenCalledWith('/chatgpt/connection');
  });
});
