/**
 * "Knowledge" (ver knowledge.ts) — lectura para cualquier sesión con
 * organización activa (la necesita el chat), escritura solo `owner`/`admin`
 * de organización (mismo criterio que tag-placement-routes.ts) — es
 * contenido de gobierno deliberado por un humano, nunca algo que el modelo
 * escriba por su cuenta.
 */
import type { FastifyInstance } from 'fastify';
import type { AuthenticatedSession } from '../lib/session-auth.js';
import { z } from 'zod';
import {
  listKnowledge,
  createKnowledgeEvent,
  updateKnowledgeEvent,
  deleteKnowledgeEvent,
  createKnowledgeParameter,
  updateKnowledgeParameter,
  deleteKnowledgeParameter,
  addEventParameter,
  removeEventParameter,
  setEventParameterOptional,
} from './knowledge.js';
import { requireOrgAdmin } from '../lib/authorize.js';
import { requireSession } from '../lib/session-auth.js';
import { AppError } from '../lib/errors.js';

const eventBodySchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().min(1).max(50),
});

// Exclusivo de parámetros — nunca tipos de programación, ver knowledge.ts ParameterType.
const parameterBodySchema = eventBodySchema.extend({
  type: z.enum(['text', 'number', 'currency', 'date', 'product_list']).nullable().optional(),
});

// `isOptional` opcional en el body — default false (obligatorio), mismo
// default que `addEventParameter` (gtm/knowledge.ts). Se completa al alta
// desde el picker; cambiarlo después va por el PUT de abajo.
const eventParameterBodySchema = z.object({ parameterId: z.string().min(1), isOptional: z.boolean().optional() });
const eventParameterOptionalBodySchema = z.object({ isOptional: z.boolean() });

/** `requireOrgAdmin`/`requireSession` ya garantizan que hay organización activa (tiran si no) — esto solo lo vuelve a angostar de `string | null` a `string` para TypeScript, sin un `!`. */
function activeOrgId(session: AuthenticatedSession): string {
  if (!session.activeOrganizationId) {
    throw new AppError('VALIDATION_ERROR', 'Elige una organización activa primero.');
  }
  return session.activeOrganizationId;
}

export function registerKnowledgeRoutes(app: FastifyInstance): void {
  app.get('/api/organizations/active/knowledge', async (request) => {
    const session = await requireSession(request);
    return listKnowledge(activeOrgId(session));
  });

  app.post<{ Body: unknown }>('/api/organizations/active/knowledge/events', async (request) => {
    const session = await requireOrgAdmin(request);
    const body = eventBodySchema.parse(request.body);
    return createKnowledgeEvent(activeOrgId(session), body);
  });

  app.put<{ Params: { id: string }; Body: unknown }>(
    '/api/organizations/active/knowledge/events/:id',
    async (request) => {
      const session = await requireOrgAdmin(request);
      const body = eventBodySchema.parse(request.body);
      return updateKnowledgeEvent(activeOrgId(session), request.params.id, body);
    }
  );

  app.delete<{ Params: { id: string } }>('/api/organizations/active/knowledge/events/:id', async (request) => {
    const session = await requireOrgAdmin(request);
    await deleteKnowledgeEvent(activeOrgId(session), request.params.id);
    return { deleted: true };
  });

  app.post<{ Params: { eventId: string }; Body: unknown }>(
    '/api/organizations/active/knowledge/events/:eventId/parameters',
    async (request) => {
      const session = await requireOrgAdmin(request);
      const body = eventParameterBodySchema.parse(request.body);
      await addEventParameter(activeOrgId(session), request.params.eventId, body.parameterId, body.isOptional);
      return { linked: true };
    }
  );

  app.put<{ Params: { eventId: string; parameterId: string }; Body: unknown }>(
    '/api/organizations/active/knowledge/events/:eventId/parameters/:parameterId',
    async (request) => {
      const session = await requireOrgAdmin(request);
      const body = eventParameterOptionalBodySchema.parse(request.body);
      await setEventParameterOptional(
        activeOrgId(session),
        request.params.eventId,
        request.params.parameterId,
        body.isOptional
      );
      return { isOptional: body.isOptional };
    }
  );

  app.delete<{ Params: { eventId: string; parameterId: string } }>(
    '/api/organizations/active/knowledge/events/:eventId/parameters/:parameterId',
    async (request) => {
      const session = await requireOrgAdmin(request);
      await removeEventParameter(activeOrgId(session), request.params.eventId, request.params.parameterId);
      return { linked: false };
    }
  );

  app.post<{ Body: unknown }>('/api/organizations/active/knowledge/parameters', async (request) => {
    const session = await requireOrgAdmin(request);
    const body = parameterBodySchema.parse(request.body);
    return createKnowledgeParameter(activeOrgId(session), body);
  });

  app.put<{ Params: { id: string }; Body: unknown }>(
    '/api/organizations/active/knowledge/parameters/:id',
    async (request) => {
      const session = await requireOrgAdmin(request);
      const body = parameterBodySchema.parse(request.body);
      return updateKnowledgeParameter(activeOrgId(session), request.params.id, body);
    }
  );

  app.delete<{ Params: { id: string } }>('/api/organizations/active/knowledge/parameters/:id', async (request) => {
    const session = await requireOrgAdmin(request);
    await deleteKnowledgeParameter(activeOrgId(session), request.params.id);
    return { deleted: true };
  });
}
