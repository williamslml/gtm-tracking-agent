/**
 * Endpoints de la pantalla de preferencias de notificación — ver
 * ARCHITECTURE.md.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getNotificationPreferences, upsertNotificationPreferences } from './preferences.js';
import { requireSelf } from '../lib/authorize.js';

const updateBodySchema = z.object({
  email: z.string().email(),
  // '' desde el frontend significa "sacar el segundo correo" — se guarda
  // como null, nunca como string vacío (ver upsertNotificationPreferences).
  secondaryEmail: z.union([z.literal(''), z.string().email()]).optional(),
  notifyApprovalReady: z.boolean().optional(),
  notifyPublished: z.boolean().optional(),
  notifyGa4Alerts: z.boolean().optional(),
  notifyValidationFailures: z.boolean().optional(),
});

export function registerNotificationRoutes(app: FastifyInstance): void {
  app.get<{ Params: { userId: string } }>('/api/users/:userId/notification-preferences', async (request) => {
    await requireSelf(request, request.params.userId);
    const preferences = await getNotificationPreferences(request.params.userId);
    return (
      preferences ?? {
        userId: request.params.userId,
        email: null,
        secondaryEmail: null,
        notifyApprovalReady: true,
        notifyPublished: true,
        notifyGa4Alerts: true,
        notifyValidationFailures: true,
      }
    );
  });

  app.put<{ Params: { userId: string }; Body: unknown }>(
    '/api/users/:userId/notification-preferences',
    async (request) => {
      await requireSelf(request, request.params.userId);
      const { secondaryEmail, ...body } = updateBodySchema.parse(request.body);
      return upsertNotificationPreferences({
        userId: request.params.userId,
        ...body,
        secondaryEmail: secondaryEmail === undefined ? undefined : secondaryEmail || null,
      });
    }
  );
}
