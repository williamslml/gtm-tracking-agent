/**
 * Único archivo de test que mockea el SDK de Resend — ver
 * src/notifications/resend-gateway.ts, la única implementación concreta.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const sendMock = vi.fn();
vi.mock('resend', () => ({
  Resend: vi.fn().mockImplementation(function () {
    return { emails: { send: sendMock } };
  }),
}));

import { getEmailGateway, resetEmailGatewayForTests } from '../src/notifications/resend-gateway.js';

beforeEach(() => {
  resetEmailGatewayForTests();
  sendMock.mockReset();
  process.env.RESEND_API_KEY = 'test-key';
  process.env.NOTIFICATIONS_FROM_EMAIL = 'no-reply@ejemplo.com';
});

describe('ResendEmailGateway', () => {
  it('envía con from/to/subject/react y sin error', async () => {
    sendMock.mockResolvedValue({ data: { id: 'email-1' }, error: null });
    const gateway = getEmailGateway();

    await gateway.sendEmail({
      to: 'x@ejemplo.com',
      subject: 'Asunto',
      react: { type: 'div', props: {}, key: null } as never,
    });

    expect(sendMock).toHaveBeenCalledWith(
      expect.objectContaining({ from: 'no-reply@ejemplo.com', to: 'x@ejemplo.com', subject: 'Asunto' })
    );
  });

  it('lanza AppError si Resend devuelve un error', async () => {
    sendMock.mockResolvedValue({ data: null, error: { message: 'dominio no verificado', name: 'validation_error' } });
    const gateway = getEmailGateway();

    await expect(
      gateway.sendEmail({ to: 'x@ejemplo.com', subject: 'Asunto', react: {} as never })
    ).rejects.toMatchObject({ code: 'EXTERNAL_SERVICE_ERROR' });
  });

  it('lanza CONFIG_ERROR si falta NOTIFICATIONS_FROM_EMAIL', async () => {
    delete process.env.NOTIFICATIONS_FROM_EMAIL;
    const gateway = getEmailGateway();

    await expect(
      gateway.sendEmail({ to: 'x@ejemplo.com', subject: 'Asunto', react: {} as never })
    ).rejects.toMatchObject({
      code: 'CONFIG_ERROR',
    });
  });
});
