/**
 * Política de ubicación de tags por tipo (ver tag-placement-policy.ts) —
 * lectura para cualquier sesión con organización activa (la necesita el
 * chat para saber dónde crear cada tipo de tag), escritura solo
 * `owner`/`admin` de organización (convención compartida, no personal).
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getTagPlacementPolicy, setTagPlacementPolicy } from './tag-placement-policy.js';
import { listHubsWithLiveTrackingSdk } from './tracking-sdk-hub.js';
import { resolveAgentCredential } from './credentials.js';
import { requireOrgAdmin } from '../lib/authorize.js';
import { requireSession } from '../lib/session-auth.js';
import { AppError } from '../lib/errors.js';

const pairSchema = z.object({
  customHtmlProperty: z.string().min(1),
  listenerProperty: z.string().min(1),
});

const setPolicyBodySchema = z.object({
  mode: z.enum(['independent', 'split_by_type']),
  pairs: z.array(pairSchema).optional(),
});

export function registerTagPlacementRoutes(app: FastifyInstance): void {
  app.get('/api/organizations/active/tag-placement-policy', async (request) => {
    const session = await requireSession(request);
    if (!session.activeOrganizationId) {
      throw new AppError('VALIDATION_ERROR', 'Elige una organización activa primero.');
    }
    return getTagPlacementPolicy(session.activeOrganizationId);
  });

  app.put<{ Body: unknown }>('/api/organizations/active/tag-placement-policy', async (request) => {
    const session = await requireOrgAdmin(request);
    if (!session.activeOrganizationId) {
      throw new AppError('VALIDATION_ERROR', 'Elige una organización activa primero.');
    }
    const body = setPolicyBodySchema.parse(request.body);
    const saved = await setTagPlacementPolicy(session.activeOrganizationId, body, session.email);
    // Aviso, nunca bloqueo: el receptor de un par no lleva el SDK de tracking
    // (tracking-sdk-hub.ts). Si ya lo tiene publicado, la UI lo avisa y se
    // quita por el flujo normal (Pendientes y Aprobación), nunca solo.
    const sdkOnHubAliases = await listHubsWithLiveTrackingSdk(saved, resolveAgentCredential);
    return { ...saved, sdkOnHubAliases };
  });
}
