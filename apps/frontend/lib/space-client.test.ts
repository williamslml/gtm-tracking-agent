import { afterEach, describe, expect, it, vi } from 'vitest';

import { createPasswordReset, inviteMember, joinSpace, listSpaces } from './space-client';

const space = { key: 'k', workerUrl: 'https://gtm-agent.team.workers.dev', name: 'Equipo', role: 'owner' as const, joinedAt: 0 };
const install = (api: Record<string, unknown>) => { window.desktopBridge = api as unknown as Window['desktopBridge']; };
afterEach(() => { window.desktopBridge = undefined; });

describe('cliente de espacios', () => {
  it('pide operaciones por nombre, sin armar rutas', async () => {
    const runSpaceOperation = vi.fn().mockResolvedValue({ ok: true, status: 201, data: { id: '1' } });
    install({ runSpaceOperation });
    await inviteMember(space, 'a@example.com');
    expect(runSpaceOperation).toHaveBeenCalledWith({ key: 'k', operation: 'create-invitation', params: { email: 'a@example.com' } });
  });

  it('pide el enlace para restablecer la contraseña de un integrante', async () => {
    const runSpaceOperation = vi.fn().mockResolvedValue({ ok: true, status: 201, data: { link: 'relay-app://reset?space=x&token=y', expiresAt: 9 } });
    install({ runSpaceOperation });
    await expect(createPasswordReset(space, 'm1')).resolves.toEqual({ link: 'relay-app://reset?space=x&token=y', expiresAt: 9 });
    expect(runSpaceOperation).toHaveBeenCalledWith({ key: 'k', operation: 'create-password-reset', params: { memberId: 'm1' } });
  });

  it('acepta el enlace de restablecimiento como texto', async () => {
    install({ runSpaceOperation: vi.fn().mockResolvedValue({ ok: true, status: 201, data: 'relay-app://reset?a=1' }) });
    await expect(createPasswordReset(space, 'm1')).resolves.toEqual({ link: 'relay-app://reset?a=1', expiresAt: undefined });
  });

  it('traduce los errores del espacio', async () => {
    install({ joinSpace: vi.fn().mockResolvedValue({ ok: false, error: 'invitation_expired_or_used' }) });
    await expect(joinSpace('relay-app://invite')).rejects.toThrow('La invitación venció o ya se usó.');
  });

  it('quita el prefijo técnico de los errores del proceso principal', async () => {
    install({ listSpaces: vi.fn().mockRejectedValue(new Error("Error invoking remote method 'space:list': Error: No se pudo leer la lista de espacios.")) });
    await expect(listSpaces()).rejects.toThrow(/^No se pudo leer la lista de espacios\.$/);
  });
});
