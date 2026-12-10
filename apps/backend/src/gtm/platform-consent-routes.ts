/**
 * Conexiones ("Partners") de una propiedad — rutas HTTP (ver SECURITY.md §24 y
 * la propuesta "Partners" del usuario, 2026-09-17).
 *
 * Son el acto humano que habilita instalar la plantilla oficial de una
 * plataforma: `templates.import_from_gallery` exige `acknowledgePermissions:
 * true` y eso mete código de terceros en el contenedor del cliente, así que la
 * decisión no puede venir de un parámetro del modelo de IA.
 *
 * El usuario configura sus conexiones una sola vez (con alias) desde el detalle
 * de la propiedad, y después el chat sólo las selecciona por alias.
 *
 * Roles: leer `viewer`+, crear/editar/revocar `editor`+ (no publica nada).
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authorize } from '../lib/authorize.js';
import { getGtmClientForCredential, getProperty } from './client.js';
import { resolveAgentCredential } from './credentials.js';
import { suggestPlatforms } from './platform-suggestions.js';
import { AppError } from '../lib/errors.js';
import {
  getPlatformConsentById,
  getPlatformConsents,
  grantPlatformConsent,
  revokePlatformConsent,
  updatePlatformConsent,
  findDuplicateDestinations,
  listOrganizationPlatformConnections,
} from './platform-consents.js';
import { SUPPORTED_PLATFORMS } from './platform-catalog.js';

/**
 * Máximo del alias de una conexión (pedido explícito del usuario,
 * 2026-09-18): es la etiqueta corta con la que el chat la identifica, así que
 * se valida acá además del `maxLength` de los inputs del frontend.
 */
const aliasSchema = z
  .string()
  .max(10, 'El alias puede tener como máximo 10 caracteres.')
  .nullable();

/**
 * Dónde aplica la conexión (dominio, subdominio o rutas, mismo modelo que el
 * rol del contenedor). `null` u omitido: todo el alcance del contenedor.
 */
const scopeSchema = z
  .object({
    type: z.enum(['domain', 'subdomain', 'routes']),
    host: z.string().max(253).nullable().optional(),
    routes: z.array(z.string().min(1).max(300)).max(50).optional(),
  })
  .nullable();

/** Aviso de destino duplicado en la organización (nunca bloquea; ver platform-consents.ts). */
async function duplicateDestinationWarnings(propertyAlias: string): Promise<string[]> {
  const property = await getProperty(propertyAlias);
  if (!property.organizationId) return [];
  const connections = await listOrganizationPlatformConnections(property.organizationId);
  return findDuplicateDestinations(connections).filter((warning) => warning.includes(propertyAlias));
}

const grantBodySchema = z.object({
  platform: z.enum(SUPPORTED_PLATFORMS as [string, ...string[]]),
  platformId: z.string().nullable().optional(),
  alias: aliasSchema.optional(),
  galleryOwner: z.string().nullable().optional(),
  galleryRepository: z.string().nullable().optional(),
  scope: scopeSchema.optional(),
});

const patchBodySchema = z.object({
  platform: z.enum(SUPPORTED_PLATFORMS as [string, ...string[]]).optional(),
  platformId: z.string().nullable().optional(),
  alias: aliasSchema.optional(),
  scope: scopeSchema.optional(),
});

export function registerPlatformConsentRoutes(app: FastifyInstance): void {
  /** IDs que las etiquetas publicadas ya usan, para elegirlos al agregar una plataforma. */
  app.get('/api/properties/:propertyAlias/platform-suggestions', async (request) => {
    const { propertyAlias } = request.params as { propertyAlias: string };
    await authorize(request, propertyAlias, 'viewer');
    const client = getGtmClientForCredential(await resolveAgentCredential(propertyAlias));
    const live = await client.getLiveVersion(await getProperty(propertyAlias));
    return { suggestions: suggestPlatforms(live?.tag ?? []) };
  });

  app.get('/api/properties/:propertyAlias/platform-consents', async (request) => {
    const { propertyAlias } = request.params as { propertyAlias: string };
    await authorize(request, propertyAlias, 'viewer');
    const consents = await getPlatformConsents(propertyAlias);
    return { consents, warnings: await duplicateDestinationWarnings(propertyAlias) };
  });

  app.post('/api/properties/:propertyAlias/platform-consents', async (request) => {
    const { propertyAlias } = request.params as { propertyAlias: string };
    const session = await authorize(request, propertyAlias, 'editor');
    const parsed = grantBodySchema.safeParse(request.body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', `Body inválido: ${parsed.error.issues.map((i) => i.message).join('; ')}`);
    }
    const consent = await grantPlatformConsent({
      propertyAlias,
      platform: parsed.data.platform,
      platformId: parsed.data.platformId ?? null,
      alias: parsed.data.alias ?? null,
      galleryOwner: parsed.data.galleryOwner ?? null,
      galleryRepository: parsed.data.galleryRepository ?? null,
      scope: parsed.data.scope,
      userId: session.userId,
    });
    return { consent, warnings: await duplicateDestinationWarnings(propertyAlias) };
  });

  app.patch('/api/properties/:propertyAlias/platform-consents/:consentId', async (request) => {
    const { propertyAlias, consentId } = request.params as { propertyAlias: string; consentId: string };
    await authorize(request, propertyAlias, 'editor');
    const existing = await getPlatformConsentById(consentId);
    if (!existing || existing.propertyAlias !== propertyAlias) {
      throw new AppError('VALIDATION_ERROR', `La conexión "${consentId}" no pertenece a "${propertyAlias}".`);
    }
    const parsed = patchBodySchema.safeParse(request.body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', `Body inválido: ${parsed.error.issues.map((i) => i.message).join('; ')}`);
    }
    await updatePlatformConsent(consentId, parsed.data);
    return { updated: true, warnings: await duplicateDestinationWarnings(propertyAlias) };
  });

  app.delete('/api/properties/:propertyAlias/platform-consents/:consentId', async (request) => {
    const { propertyAlias, consentId } = request.params as { propertyAlias: string; consentId: string };
    await authorize(request, propertyAlias, 'editor');
    const existing = await getPlatformConsentById(consentId);
    if (!existing || existing.propertyAlias !== propertyAlias) {
      throw new AppError('VALIDATION_ERROR', `La conexión "${consentId}" no pertenece a "${propertyAlias}".`);
    }
    await revokePlatformConsent(consentId);
    return { revoked: true };
  });
}
