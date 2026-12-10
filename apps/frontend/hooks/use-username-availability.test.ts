import { describe, it, expect, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useUsernameAvailability } from './use-username-availability';
import { authClient } from '../lib/auth-client';

vi.mock('../lib/auth-client', () => ({ authClient: { isUsernameAvailable: vi.fn() } }));

describe('useUsernameAvailability', () => {
  it('una respuesta que llega después de vaciar el campo no lo marca como disponible', async () => {
    vi.useFakeTimers();
    let resolveCheck: (value: { data: { available: boolean } }) => void = () => {};
    vi.mocked(authClient.isUsernameAvailable).mockImplementation(
      () => new Promise((resolve) => (resolveCheck = resolve)) as ReturnType<typeof authClient.isUsernameAvailable>
    );
    const { result, rerender } = renderHook(({ name }) => useUsernameAvailability(name), {
      initialProps: { name: 'nombre_valido' },
    });

    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    rerender({ name: '' });
    await act(async () => {
      resolveCheck({ data: { available: true } });
    });

    expect(result.current.status).toBe('idle');
    vi.useRealTimers();
  });
});
