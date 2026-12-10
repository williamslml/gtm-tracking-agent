/**
 * Rol, alcance y relaciones de cada contenedor (container-roles.ts) y la
 * detección que los sugiere (container-detection.ts). Ver API.md.
 *
 * - Leer: `viewer`+ sobre la propiedad.
 * - Guardar: `editor`+; si el cambio puede instalar o dejar de instalar el
 *   SDK (confirmar constructor, cambiar su alcance, quitarle ese rol o, siendo
 *   constructor, ganar o perder el estilo de etiquetado `sdk`) exige
 *   `approver`+, porque confirmar un constructor lleva a la publicación
 *   automática del SDK (único flujo que publica sin Aprobación, ver
 *   CLAUDE.md). Esa publicación usa el mismo `installAndPublishTrackingSdk`
 *   de siempre, con su workspace exclusivo y su guard intactos.
 * - El paso «¿Qué hace este contenedor?» del alta manda también los estilos
 *   de etiquetado (`taggingStyles`): se guardan ANTES que los roles y antes
 *   de decidir si se instala el SDK, así un contenedor solo nativo nunca lo
 *   recibe al confirmarse como constructor.
 * - Detectar: `editor`+; solo sugiere, nunca guarda.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  findBuilderConflicts,
  getContainerRole,
  getSdkRoleGate,
  listOrganizationContainerRoles,
  roleChangeAffectsSdk,
  setContainerRole,
} from './container-roles.js';
import { detectContainerRoles } from './container-detection.js';
import { getProperty, updatePropertyTaggingStyles } from './client.js';
import { normalizeTaggingStyles, TAGGING_STYLES, taggingStylesOf } from './tagging-style.js';
import { resolveAgentCredential } from './credentials.js';
import { installAndPublishTrackingSdk } from './sdk-install-and-publish.js';
import { authorize } from '../lib/authorize.js';
import { requireSession } from '../lib/session-auth.js';
import { AppError } from '../lib/errors.js';
import { childLogger } from '../lib/logger.js';

const log = childLogger('gtm.container-role-routes');

const roleBodySchema = z.object({
  // Roles no exclusivos: uno, los dos, ninguno (no gestionado) o null (sin confirmar).
  roles: z.array(z.enum(['builder', 'tracking'])).max(2).nullable(),
  scope: z
    .object({
      type: z.enum(['domain', 'subdomain', 'routes']),
      host: z.string().max(253).nullable().optional(),
      routes: z.array(z.string().min(1).max(300)).max(50).optional(),
    })
    .optional(),
  receivesFrom: z.array(z.string().min(1)).max(10).optional(),
  // Estilos de etiquetado (paso de alta): opcional; si viene, al menos uno.
  taggingStyles: z
    .array(z.enum(TAGGING_STYLES))
    .min(1, 'Elige al menos una forma de etiquetar')
    .max(TAGGING_STYLES.length)
    .optional(),
});

const detectionBodySchema = z.object({
  urls: z.array(z.string().url()).min(1).max(6).optional(),
});

export function registerContainerRoleRoutes(app: FastifyInstance): void {
  app.get('/api/organizations/active/container-roles', async (request) => {
    const session = await requireSession(request);
    if (!session.activeOrganizationId) {
      throw new AppError('VALIDATION_ERROR', 'Elige primero una organización activa.');
    }
    const roles = await listOrganizationContainerRoles(session.activeOrganizationId);
    return { roles, conflicts: findBuilderConflicts(roles) };
  });

  app.get<{ Params: { propertyAlias: string } }>('/api/properties/:propertyAlias/container-role', async (request) => {
    const { propertyAlias } = request.params;
    await authorize(request, propertyAlias, 'viewer');
    return getContainerRole(propertyAlias);
  });

  app.put<{ Params: { propertyAlias: string }; Body: unknown }>(
    '/api/properties/:propertyAlias/container-role',
    async (request) => {
      const { propertyAlias } = request.params;
      await authorize(request, propertyAlias, 'editor');
      const body = roleBodySchema.parse(request.body);
      const current = await getContainerRole(propertyAlias);
      const stylesBefore = taggingStylesOf(await getProperty(propertyAlias));
      const stylesAfter = body.taggingStyles ? normalizeTaggingStyles(body.taggingStyles) : stylesBefore;
      const affectsSdk = roleChangeAffectsSdk(current, body, { before: stylesBefore, after: stylesAfter });
      const session = await authorize(request, propertyAlias, affectsSdk ? 'approver' : 'editor');

      // Estilos primero: la decisión del SDK de abajo tiene que verlos ya guardados.
      if (body.taggingStyles) await updatePropertyTaggingStyles(propertyAlias, stylesAfter);
      const saved = await setContainerRole(propertyAlias, body, session.email);

      // Ahora lleva el SDK (constructor confirmado que admite `sdk`, mismo punto
      // único de decisión que la instalación): misma instalación proactiva que
      // al conectar la propiedad, en segundo plano (no bloquea la respuesta).
      if (affectsSdk && (await getSdkRoleGate(propertyAlias)) === 'install') {
        void (async () => {
          try {
            const credential = await resolveAgentCredential(propertyAlias);
            const result = await installAndPublishTrackingSdk(propertyAlias, credential, session.email);
            log.info({ propertyAlias, result: result.status }, 'SDK de tracking: resultado al confirmar el constructor');
          } catch (error) {
            log.warn({ err: error, propertyAlias }, 'no se pudo instalar/publicar el SDK al confirmar el constructor');
          }
        })();
      }
      return saved;
    }
  );

  app.post<{ Params: { propertyAlias: string }; Body: unknown }>(
    '/api/properties/:propertyAlias/container-detection',
    async (request) => {
      const { propertyAlias } = request.params;
      await authorize(request, propertyAlias, 'editor');
      const body = detectionBodySchema.parse(request.body ?? {});
      const property = await getProperty(propertyAlias);
      if (!property.organizationId) {
        throw new AppError('VALIDATION_ERROR', 'Esta propiedad no pertenece a ninguna organización.');
      }
      const urls = body.urls ?? (property.baseUrl ? [property.baseUrl] : []);
      if (urls.length === 0) {
        throw new AppError('VALIDATION_ERROR', 'Indica la dirección del sitio para revisar qué contenedores carga.');
      }
      return detectContainerRoles(property.organizationId, urls);
    }
  );
}
