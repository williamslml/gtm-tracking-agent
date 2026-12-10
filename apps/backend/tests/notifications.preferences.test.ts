/**
 * Ver DATABASE.md, `notification_preferences` — el rollback nunca es
 * configurable, por eso no hay ningún campo notifyRollback acá.
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { getNotificationPreferences, upsertNotificationPreferences } from '../src/notifications/preferences.js';
import { buildServer } from '../src/server.js';

describe('notification preferences', () => {
  it('devuelve null si el usuario nunca configuró nada', async () => {
    expect(await getNotificationPreferences('usuario-inexistente')).toBeNull();
  });

  it('crea con los defaults (ambos en true, sin segundo correo) si no existía', async () => {
    const prefs = await upsertNotificationPreferences({ userId: 'u1', email: 'u1@ejemplo.com' });
    expect(prefs).toEqual({
      userId: 'u1',
      email: 'u1@ejemplo.com',
      secondaryEmail: null,
      notifyApprovalReady: true,
      notifyPublished: true,
      notifyGa4Alerts: true,
      notifyValidationFailures: true,
    });
  });

  it('actualiza solo los campos provistos, preservando el resto', async () => {
    await upsertNotificationPreferences({ userId: 'u2', email: 'u2@ejemplo.com', notifyApprovalReady: false });
    const updated = await upsertNotificationPreferences({
      userId: 'u2',
      email: 'u2@ejemplo.com',
      notifyPublished: false,
    });

    expect(updated).toEqual({
      userId: 'u2',
      email: 'u2@ejemplo.com',
      secondaryEmail: null,
      notifyApprovalReady: false,
      notifyPublished: false,
      notifyGa4Alerts: true,
      notifyValidationFailures: true,
    });
  });

  it('guarda y después saca el segundo correo (undefined preserva, null/omitido lo saca)', async () => {
    await upsertNotificationPreferences({
      userId: 'u3',
      email: 'u3@ejemplo.com',
      secondaryEmail: 'respaldo@ejemplo.com',
    });
    const preserved = await upsertNotificationPreferences({
      userId: 'u3',
      email: 'u3@ejemplo.com',
      notifyPublished: false,
    });
    expect(preserved.secondaryEmail).toBe('respaldo@ejemplo.com');

    const removed = await upsertNotificationPreferences({
      userId: 'u3',
      email: 'u3@ejemplo.com',
      secondaryEmail: null,
    });
    expect(removed.secondaryEmail).toBeNull();
  });
});

describe('registrarse crea las preferencias solo, con ambos avisos activos (gap real: antes quedaban en null hasta que la persona entraba a Ajustes y guardaba a mano)', () => {
  it('el hook de auth.ts crea la fila con el email real de la cuenta y los defaults en true', async () => {
    const email = `nueva-${randomUUID()}@ejemplo.com`;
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
    expect(response.statusCode).toBe(200);
    const userId = response.json().user.id as string;

    const prefs = await getNotificationPreferences(userId);
    expect(prefs).toEqual({
      userId,
      email,
      secondaryEmail: null,
      notifyApprovalReady: true,
      notifyPublished: true,
      notifyGa4Alerts: true,
      notifyValidationFailures: true,
    });
  });
});
