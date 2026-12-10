/**
 * `resolveWorkspaceId`: un workspace ajeno al activo se comprueba contra GTM una
 * vez por minuto y por propiedad, y un rechazo nunca se guarda.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getGtmClientForCredential, getProperty } from '../src/gtm/client.js';
import { resolveWorkspaceId } from '../src/gtm/workspace-resolution.js';

vi.mock('../src/gtm/client.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/gtm/client.js')>()),
  getGtmClientForCredential: vi.fn(),
  getProperty: vi.fn(),
}));
vi.mock('../src/gtm/credentials.js', () => ({ resolveAgentCredential: vi.fn(async () => ({ source: 'service_account' })) }));

const listWorkspaces = vi.fn(async () => [{ workspaceId: '5' }, { workspaceId: '9' }]);

beforeEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  vi.mocked(getGtmClientForCredential).mockReturnValue({ listWorkspaces } as never);
});

describe('resolveWorkspaceId', () => {
  it('sin override devuelve el activo sin leer GTM', async () => {
    vi.mocked(getProperty).mockResolvedValue({ alias: 'a1', containerId: 'c1', activeWorkspaceId: '5' } as never);
    await expect(resolveWorkspaceId('a1')).resolves.toBe('5');
    expect(listWorkspaces).not.toHaveBeenCalled();
  });

  it('comprueba un workspace ajeno una sola vez dentro de la ventana y otra vez al vencer', async () => {
    vi.mocked(getProperty).mockResolvedValue({ alias: 'a2', containerId: 'c2', activeWorkspaceId: '5' } as never);
    vi.useFakeTimers();
    await expect(resolveWorkspaceId('a2', '9')).resolves.toBe('9');
    await expect(resolveWorkspaceId('a2', '9')).resolves.toBe('9');
    expect(listWorkspaces).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(61_000);
    await resolveWorkspaceId('a2', '9');
    expect(listWorkspaces).toHaveBeenCalledTimes(2);
  });

  it('un workspace que no es de la propiedad se rechaza siempre y no se guarda', async () => {
    vi.mocked(getProperty).mockResolvedValue({ alias: 'a3', containerId: 'c3', activeWorkspaceId: '5' } as never);
    await expect(resolveWorkspaceId('a3', '77')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(resolveWorkspaceId('a3', '77')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(listWorkspaces).toHaveBeenCalledTimes(2);
  });

  it('el mismo id en otra propiedad se comprueba aparte', async () => {
    vi.mocked(getProperty).mockResolvedValueOnce({ alias: 'a4', containerId: 'c4', activeWorkspaceId: '5' } as never);
    await resolveWorkspaceId('a4', '9');
    vi.mocked(getProperty).mockResolvedValueOnce({ alias: 'a5', containerId: 'c5', activeWorkspaceId: '5' } as never);
    await resolveWorkspaceId('a5', '9');
    expect(listWorkspaces).toHaveBeenCalledTimes(2);
  });
});
