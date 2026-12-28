import { z } from 'zod';
import { readLiveVersion } from '../../catalog/published.js';
import { getProperty } from '../../gtm/client.js';
import { baseHasOwnGalleryTemplate, galleryRefFor, getPlatformSpec, platformNeedsGalleryTemplate, type PlatformId, type PlatformSpec } from '../../gtm/platform-catalog.js';
import {
  findDuplicateDestinations,
  getPlatformConsentById,
  grantPlatformConsent,
  listPlatformConnections,
  revokePlatformConsent,
  updatePlatformConsent,
} from '../../gtm/platform-consents.js';
import { describeScopeText } from '../../gtm/container-roles.js';
import { suggestPlatforms } from '../../gtm/platform-suggestions.js';
import { AppError } from '../../lib/errors.js';
import { aliasParam, idParam, workspaceParam, type Registrar } from '../tool.js';
import * as gtm from '../tools/gtm.tools.js';
import { scopeParam } from './properties.js';

const PLATFORMS = ['ga4', 'google_ads', 'floodlight', 'meta', 'tiktok', 'bing', 'clarity', 'linkedin', 'x_ads'] as const satisfies readonly PlatformId[];
const platformParam = z.enum(PLATFORMS);
const shortName = z.string().trim().max(10).nullable().describe('Nombre corto para distinguir dos cuentas de la misma plataforma.');

const ID_FORMAT: Partial<Record<PlatformId, [RegExp, string]>> = {
  ga4: [/^G-[A-Z0-9]{4,15}$/, 'G-XXXXXXXXXX'],
  google_ads: [/^AW-\d{6,15}$/, 'AW-XXXXXXXXX'],
  floodlight: [/^(DC-)?\d{5,15}$/, 'DC-XXXXXXX'],
  meta: [/^\d{6,20}$/, 'el número del píxel'],
};

function assertPlatformId(platform: PlatformId, platformId: string): void {
  const [pattern, example] = ID_FORMAT[platform] ?? [/^[\w-]{3,40}$/, 'letras y números'];
  if (!pattern.test(platformId)) throw new AppError('VALIDATION_ERROR', `Ese ID no tiene el formato de ${getPlatformSpec(platform)?.label ?? platform} (${example}).`);
}

/** Plantillas que instala una plataforma: la de los eventos y, si es otra, la de la base. */
function templatesOf(spec: PlatformSpec): string[] {
  if (!platformNeedsGalleryTemplate(spec)) return [];
  const refs = [galleryRefFor(spec, 'event'), ...(baseHasOwnGalleryTemplate(spec) ? [galleryRefFor(spec, 'base')] : [])];
  return refs.flatMap((ref) => (ref ? [`${ref.owner}/${ref.repository}${ref.sha ? ` (revisión fija ${ref.sha.slice(0, 8)})` : ''}`] : []));
}

async function duplicates(client: string, alias: string): Promise<string[]> {
  return findDuplicateDestinations(await listPlatformConnections(client)).filter((text) => text.includes(alias));
}

export function registerPlatformTools(tool: Registrar): void {
  tool('gtm_get_platform_status', {
    title: 'Ver plataformas',
    description:
      'Estado de cada plataforma: no-consent (falta que la persona la acepte), template-missing (falta la plantilla), not-installed (falta la base), paused (la base está en pausa: reactívala, no la dupliques), installed-not-published e installed.',
    input: { propertyAlias: aliasParam, workspaceId: workspaceParam },
    access: 'read',
    run: ({ propertyAlias, workspaceId }) => gtm.gtm_get_platform_status(propertyAlias, workspaceId),
  });

  tool('gtm_suggest_platforms', {
    title: 'Sugerir plataformas',
    description: 'Busca en lo publicado los IDs de plataformas que ya se usan, para proponer sus conexiones. No reconoce un ID que sale de una variable.',
    input: { propertyAlias: aliasParam },
    access: 'read',
    run: async ({ propertyAlias }) => {
      const live = await readLiveVersion(propertyAlias);
      return suggestPlatforms(live?.tag ?? [], live?.customTemplate ?? []);
    },
  });

  tool('gtm_list_platform_connections', {
    title: 'Ver destinos conectados',
    description: 'Lista los destinos conectados, dónde aplican y los que se repiten entre contenedores.',
    input: { client: z.string().max(80).optional() },
    access: 'read',
    run: async ({ client }) => {
      const connections = await listPlatformConnections(client);
      return { connections: connections.map((item) => ({ ...item, scopeText: describeScopeText(item.scope) })), duplicates: findDuplicateDestinations(connections) };
    },
  });

  tool('gtm_connect_platform', {
    title: 'Conectar una plataforma',
    description:
      'Conecta una plataforma de destino con el ID que dio la persona: nunca lo inventes. Si usa una plantilla de terceros, la persona la acepta en un diálogo. scope limita el destino a una parte del sitio; sin él, hereda el alcance del contenedor.',
    input: { propertyAlias: aliasParam, platform: platformParam, platformId: idParam, alias: shortName.optional(), scope: scopeParam.nullable().optional() },
    access: 'local',
    idempotent: true,
    run: async ({ propertyAlias, platform, platformId, alias, scope }, { ask, email }) => {
      const property = await getProperty(propertyAlias);
      const spec = getPlatformSpec(platform)!;
      assertPlatformId(platform, platformId);
      const consentedBy = await email();
      const templates = templatesOf(spec);
      await ask({
        message: [
          `Conectar ${spec.label} (${platformId}) en ${propertyAlias} (${property.containerPublicId ?? property.containerId}).`,
          ...(templates.length > 0
            ? ['', 'Se instalará en el workspace una plantilla de la galería de GTM, con código de terceros y los permisos que ella pide:', ...templates.map((name) => `- ${name}`)]
            : []),
        ].join('\n'),
        confirm: templates.length > 0 ? 'Acepto instalar la plantilla' : 'Conectar este destino',
      });
      const ref = galleryRefFor(spec, 'event');
      const connection = await grantPlatformConsent({
        propertyAlias,
        platform,
        platformId,
        alias,
        scope,
        galleryOwner: ref?.owner,
        galleryRepository: ref?.repository,
        consentedBy,
      });
      return { connection, warnings: await duplicates(property.client, propertyAlias) };
    },
  });

  tool('gtm_update_platform_connection', {
    title: 'Editar un destino',
    description: 'Cambia el ID, el nombre corto o el alcance de un destino. Los tags ya creados en GTM no cambian solos.',
    input: { connectionId: idParam, platformId: idParam.optional(), alias: shortName.optional(), scope: scopeParam.nullable().optional() },
    access: 'local',
    idempotent: true,
    run: async ({ connectionId, ...patch }, { ask }) => {
      const current = await getPlatformConsentById(connectionId);
      if (!current || current.revokedAt) throw new AppError('VALIDATION_ERROR', 'Esa conexión no existe. Revisa la lista con gtm_list_platform_connections.');
      if (patch.platformId) assertPlatformId(current.platform as PlatformId, patch.platformId);
      // El ID decide a qué cuenta llegan los datos.
      if (patch.platformId && patch.platformId !== current.platformId) {
        const property = await getProperty(current.propertyAlias);
        await ask({
          message: [
            `${getPlatformSpec(current.platform as PlatformId)?.label ?? current.platform} en ${current.propertyAlias} (${property.containerPublicId ?? property.containerId})`,
            `ID de hoy: ${current.platformId}`,
            `ID nuevo: ${patch.platformId}`,
          ].join('\n'),
          confirm: 'Cambiar el ID de este destino',
        });
      }
      await updatePlatformConsent(connectionId, patch);
      const { client } = await getProperty(current.propertyAlias);
      return { connection: await getPlatformConsentById(connectionId), warnings: await duplicates(client, current.propertyAlias) };
    },
  });

  tool('gtm_disconnect_platform', {
    title: 'Desconectar una plataforma',
    description: 'Quita la conexión y el permiso para usar su plantilla. No borra los tags que ya existen en GTM.',
    input: { connectionId: idParam },
    access: 'local',
    destructive: true,
    idempotent: true,
    run: async ({ connectionId }) => {
      await revokePlatformConsent(connectionId);
      return { disconnected: connectionId };
    },
  });

  tool('gtm_list_templates', {
    title: 'Ver plantillas',
    description: 'Lista las plantillas de la galería instaladas en el workspace, con su origen y su revisión.',
    input: { propertyAlias: aliasParam, workspaceId: workspaceParam },
    access: 'read',
    run: ({ propertyAlias, workspaceId }) => gtm.gtm_list_templates(propertyAlias, workspaceId),
  });

  tool('gtm_get_template', {
    title: 'Ver una plantilla',
    description: 'Devuelve los campos que declara una plantilla. Consúltala antes de crear su tag: los campos no se inventan.',
    input: { propertyAlias: aliasParam, workspaceId: workspaceParam, templateId: idParam },
    access: 'read',
    run: ({ propertyAlias, workspaceId, templateId }) => gtm.gtm_get_template(propertyAlias, workspaceId, templateId),
  });

  tool('gtm_ensure_template_installed', {
    title: 'Instalar una plantilla',
    description: 'Instala la plantilla de una plataforma si falta. Exige que la persona haya aceptado esa plataforma con gtm_connect_platform. Solo instala las plantillas del catálogo del plugin.',
    input: {
      propertyAlias: aliasParam,
      workspaceId: workspaceParam,
      platform: platformParam,
      galleryOwner: z.string().max(100).optional(),
      galleryRepository: z.string().max(100).optional(),
    },
    access: 'write',
    idempotent: true,
    run: ({ propertyAlias, workspaceId, platform, galleryOwner, galleryRepository }) =>
      gtm.gtm_ensure_template_installed(propertyAlias, workspaceId, platform, galleryOwner, galleryRepository),
  });
}
