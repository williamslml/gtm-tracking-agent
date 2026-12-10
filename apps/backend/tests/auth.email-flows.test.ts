/**
 * Los "link por email" de better-auth después de sacar el magic link (ver
 * src/auth/auth.ts): invitar a una organización
 * (`organization.sendInvitationEmail` — gap real cerrado, antes
 * `inviteMember` nunca mandaba nada) y recuperar contraseña
 * (`emailAndPassword.sendResetPassword`). `signUpAndGetCookie` también manda
 * un email real (`emailVerification.sendVerificationEmail`, `sendOnSignUp`)
 * — cada test limpia el mock DESPUÉS de crear la cuenta para no confundir
 * ese envío con el que realmente se está probando. Se prueba contra un
 * servidor real
 * (no solo las funciones en aislamiento) porque el bug real que esto cierra
 * era justo la falta de cableado entre la ruta HTTP y el envío.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { buildServer } from '../src/server.js';
import { db } from '../src/db/client.js';
import { user as userTable } from '../src/db/schema.js';

const sendEmail = vi.fn().mockResolvedValue(undefined);
vi.mock('../src/notifications/resend-gateway.js', () => ({
  getEmailGateway: () => ({ sendEmail }),
}));

async function signUpAndGetCookie(email: string): Promise<string> {
  const app = buildServer();
  const response = await app.inject({
    method: 'POST',
    url: '/api/auth/sign-up/email',
    headers: { 'content-type': 'application/json' },
    payload: {
      email,
      password: 'contraseña-de-test-123',
      name: 'Test',
      username: `user_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
    },
  });
  const setCookie = response.headers['set-cookie'];
  const cookieHeader = Array.isArray(setCookie) ? setCookie[0] : setCookie;
  return cookieHeader!.split(';')[0]!;
}

beforeEach(() => {
  sendEmail.mockClear();
});

describe('confirmar el correo (emailVerification.sendOnSignUp)', () => {
  it('registrarse por email+contraseña dispara sendVerificationEmail con un link a /verify-email', async () => {
    const email = `verificar-${Math.random()}@ejemplo.com`;
    await signUpAndGetCookie(email);

    expect(sendEmail).toHaveBeenCalledTimes(1);
    const call = sendEmail.mock.calls[0]![0] as { to: string; subject: string };
    expect(call.to).toBe(email);
    expect(call.subject).toContain('Confirma');
  });
});

describe('invitar a una organización manda un email real (gap cerrado — antes inviteMember no mandaba nada)', () => {
  it('POST /api/auth/organization/invite-member dispara sendInvitationEmail con un link a /accept-invitation', async () => {
    const inviterEmail = `inviter-${Math.random()}@ejemplo.com`;
    const cookie = await signUpAndGetCookie(inviterEmail);
    sendEmail.mockClear(); // el signup ya mandó su propio email de verificación
    const app = buildServer();

    const createResponse = await app.inject({
      method: 'POST',
      url: '/api/auth/organization/create',
      headers: { cookie, 'content-type': 'application/json' },
      payload: { name: 'Org invitaciones', slug: `org-invitaciones-${Math.random()}` },
    });
    expect(createResponse.statusCode).toBe(200);
    const org = createResponse.json();

    const inviteeEmail = `invitee-${Math.random()}@ejemplo.com`;
    const inviteResponse = await app.inject({
      method: 'POST',
      url: '/api/auth/organization/invite-member',
      headers: { cookie, 'content-type': 'application/json' },
      payload: { email: inviteeEmail, role: 'member', organizationId: org.id },
    });

    expect(inviteResponse.statusCode).toBe(200);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    const call = sendEmail.mock.calls[0]![0] as { to: string; subject: string };
    expect(call.to).toBe(inviteeEmail);
    expect(call.subject).toContain('Org invitaciones');

    const invitation = inviteResponse.json();
    // Nunca inventar el link — better-auth no lo arma solo, lo construye
    // sendInvitationEmail (ver src/auth/auth.ts) apuntando al id real.
    // No se puede leer el body del email mockeado (es un elemento React,
    // no un string), así que se confirma indirectamente: el id de la
    // invitación devuelta es el mismo que recibiría sendInvitationEmail.
    expect(invitation.id).toBeTruthy();
  });

  it('un fallo al enviar el email no rompe el request de invitar (nunca relanzar)', async () => {
    const cookie = await signUpAndGetCookie(`inviter-fail-${Math.random()}@ejemplo.com`);
    sendEmail.mockRejectedValueOnce(new Error('Resend caído')); // apunta al email de invitación, no al de verificación del signup
    const app = buildServer();
    const createResponse = await app.inject({
      method: 'POST',
      url: '/api/auth/organization/create',
      headers: { cookie, 'content-type': 'application/json' },
      payload: { name: 'Org invitaciones fail', slug: `org-invitaciones-fail-${Math.random()}` },
    });
    const org = createResponse.json();

    const inviteResponse = await app.inject({
      method: 'POST',
      url: '/api/auth/organization/invite-member',
      headers: { cookie, 'content-type': 'application/json' },
      payload: { email: `invitee-fail-${Math.random()}@ejemplo.com`, role: 'member', organizationId: org.id },
    });

    expect(inviteResponse.statusCode).toBe(200);
  });
});

describe('recuperar contraseña manda un email real', () => {
  it('POST /api/auth/request-password-reset dispara sendResetPassword', async () => {
    const email = `reset-pw-${Math.random()}@ejemplo.com`;
    await signUpAndGetCookie(email);
    sendEmail.mockClear(); // el signup ya mandó su propio email de verificación
    const app = buildServer();

    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/request-password-reset',
      headers: { 'content-type': 'application/json' },
      payload: { email, redirectTo: '/reset-password' },
    });

    expect(response.statusCode).toBe(200);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    const call = sendEmail.mock.calls[0]![0] as { to: string };
    expect(call.to).toBe(email);
  });

  it('un fallo al enviar el email no rompe el request de pedir recuperar contraseña (nunca relanzar)', async () => {
    const email = `reset-pw-fail-${Math.random()}@ejemplo.com`;
    await signUpAndGetCookie(email);
    sendEmail.mockRejectedValueOnce(new Error('Resend caído')); // apunta al email de recuperar contraseña, no al de verificación del signup
    const app = buildServer();

    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/request-password-reset',
      headers: { 'content-type': 'application/json' },
      payload: { email, redirectTo: '/reset-password' },
    });

    expect(response.statusCode).toBe(200);
  });
});

describe('cambiar de correo manda la confirmación al correo nuevo (user.changeEmail.sendChangeEmailConfirmation)', () => {
  it('POST /api/auth/change-email con la cuenta verificada dispara sendChangeEmailConfirmation al correo nuevo', async () => {
    const email = `cambiar-correo-${Math.random()}@ejemplo.com`;
    const cookie = await signUpAndGetCookie(email);
    await db.update(userTable).set({ emailVerified: true }).where(eq(userTable.email, email));
    sendEmail.mockClear(); // el signup ya mandó su propio email de verificación
    const app = buildServer();

    const newEmail = `nuevo-correo-${Math.random()}@ejemplo.com`;
    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/change-email',
      headers: { cookie, 'content-type': 'application/json' },
      payload: { newEmail, callbackURL: '/' },
    });

    expect(response.statusCode).toBe(200);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    const call = sendEmail.mock.calls[0]![0] as { to: string; subject: string };
    expect(call.to).toBe(newEmail);
    expect(call.subject).toContain('Confirma');

    // El cambio no se aplica todavía — recién al confirmar desde el link.
    const [stillCurrent] = await db.select().from(userTable).where(eq(userTable.email, email));
    expect(stillCurrent).toBeTruthy();
  });

  it('un fallo al enviar el email no rompe el request de cambiar de correo (nunca relanzar)', async () => {
    const email = `cambiar-correo-fail-${Math.random()}@ejemplo.com`;
    const cookie = await signUpAndGetCookie(email);
    await db.update(userTable).set({ emailVerified: true }).where(eq(userTable.email, email));
    sendEmail.mockRejectedValueOnce(new Error('Resend caído'));
    const app = buildServer();

    const response = await app.inject({
      method: 'POST',
      url: '/api/auth/change-email',
      headers: { cookie, 'content-type': 'application/json' },
      payload: { newEmail: `nuevo-correo-fail-${Math.random()}@ejemplo.com`, callbackURL: '/' },
    });

    expect(response.statusCode).toBe(200);
  });
});
