/**
 * Creación de contenedores GTM nuevos — Ajustes → Contenedores (self-service
 * onboarding, ver ARCHITECTURE.md sección 12.1). Deliberadamente fuera del
 * set de tools de chat: `gtm_create_container` no existe en API.md porque
 * no puede recibir `propertyAlias` (todavía no hay propiedad) y sin eso
 * `restrictToolsToAccessibleProperties` (src/ai/chat.ts) no tiene forma de
 * aplicarle el RBAC por propiedad — quedaría sin ninguna restricción real.
 * Gateada en su lugar por rol de organización (requireOrgAdmin).
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getGtmClient } from './client.js';
import { requireOrgAdmin } from '../lib/authorize.js';

const createContainerBodySchema = z.object({
  accountId: z.string(),
  name: z.string(),
  usageContext: z.array(z.enum(['web', 'android', 'ios'])).min(1),
});

export function registerContainerRoutes(app: FastifyInstance): void {
  app.post<{ Body: unknown }>('/api/gtm-containers', async (request) => {
    await requireOrgAdmin(request);
    const body = createContainerBodySchema.parse(request.body);
    return getGtmClient().createContainer(body.accountId, body.name, body.usageContext);
  });
}
