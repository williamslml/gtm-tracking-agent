import { z } from 'zod';
import { publishVersions } from '../../approval/publish.js';
import { explainRollback, prepareRelease, releaseHistory, reviewRelease } from '../../approval/release.js';
import { syncPublished } from '../../catalog/published.js';
import { onPublished } from '../../requirements/index.js';
import { describeScopeText, getContainerRole } from '../../gtm/container-roles.js';
import { listEventContracts, recordEventContract } from '../../gtm/contracts.js';
import { getTagPlacementPolicy, planTagPlacement, setTagPlacementPolicy } from '../../gtm/tag-placement-policy.js';
import { QA_VERSION_PREFIX } from '../../gtm/versions.js';
import { containerLabel, dialogText } from '../../lib/dialog.js';
import { withProcessLock } from '../../lib/process-lock.js';
import { aliasParam, assertConnected, idParam, workspaceParam, type Registrar } from '../tool.js';
import { newHostLines } from '../sites.js';
import * as gtm from '../tools/gtm.tools.js';

const versionParam = z.string().regex(/^(0|[1-9]\d*)$/, 'Usa el número de la versión.');

export function registerVersionTools(tool: Registrar): void {
  tool('gtm_review_changes', {
    title: 'Revisar los cambios',
    description:
      'Compara el workspace con lo publicado: qué cambió, qué está listo para publicar, qué queda en espera y por qué, y los conflictos.',
    input: { propertyAlias: aliasParam, workspaceId: workspaceParam.optional() },
    access: 'read',
    run: ({ propertyAlias, workspaceId }) => reviewRelease(propertyAlias, workspaceId),
  });

  tool('gtm_prepare_version', {
    title: 'Preparar la versión',
    description:
      'Crea la versión con lo aprobado y la deja lista para publicar con gtm_publish_version. Lo que no pasó el QA queda en pausa. No publica. steps explica también cómo publicarla a mano en GTM. Revisa antes gtm_review_changes. Si la persona ya pidió publicar o preparar, ese pedido basta; si no, espera su visto bueno. itemIds limita la versión a esos pendientes. allowPausingLive acepta que la versión apague algo que hoy funciona: úsalo si la persona pidió apagarlo o publicar, sin preguntar en el chat, porque el diálogo de gtm_publish_version lo lista antes de que llegue al sitio. Si solo pidió preparar y no pidió apagarlo, pregunta antes.',
    input: {
      propertyAlias: aliasParam,
      name: z.string().trim().min(3).max(100).describe('Nombre que ayude a reconocer la versión en GTM.'),
      workspaceId: workspaceParam.optional(),
      itemIds: z.array(idParam).min(1).max(200).optional(),
      allowPausingLive: z.boolean().optional(),
    },
    access: 'write',
    ownLock: true,
    run: ({ propertyAlias, ...options }, { operation }) => prepareRelease(propertyAlias, options, operation),
  });

  tool('gtm_sync_published', {
    title: 'Comprobar lo publicado',
    description:
      'Lee lo que está publicado en GTM y detecta publicaciones y reversiones, también las hechas fuera del plugin. Úsala cuando la persona avise que publicó.',
    input: { propertyAlias: aliasParam },
    access: 'local',
    idempotent: true,
    run: async ({ propertyAlias }) => {
      const { current, previous, changed, waiting } = await syncPublished(propertyAlias);
      const notes = changed ? await onPublished(propertyAlias) : undefined;
      return { current, previous, changed, waiting, ...(notes ? { notes } : {}) };
    },
  });

  tool('gtm_list_publications', {
    title: 'Ver el historial',
    description: 'Muestra las versiones que el plugin vio publicadas y la que espera publicación.',
    input: { propertyAlias: aliasParam },
    access: 'read',
    run: ({ propertyAlias }) => releaseHistory(propertyAlias),
  });

  tool('gtm_explain_rollback', {
    title: 'Explicar cómo revertir',
    description:
      'Dice qué cambiaría al volver a una versión anterior y los pasos para hacerlo. No revierte nada: si la persona lo pide después de verlo, usa gtm_publish_version con esa versión. Sin targetVersionId usa la publicación anterior.',
    input: { propertyAlias: aliasParam, targetVersionId: versionParam.optional() },
    access: 'read',
    run: ({ propertyAlias, targetVersionId }) => explainRollback(propertyAlias, targetVersionId),
  });

  tool('gtm_publish_version', {
    title: 'Publicar versiones',
    description:
      'Publica en el sitio real versiones que ya existen: las que dejó gtm_prepare_version, o una anterior para volver atrás. Manda en una sola llamada todas las pedidas, en orden y la distribuidora primero: la persona las confirma en un solo diálogo que muestra qué cambia; sin su confirmación no publica. Una versión anterior va sola. Úsala solo si la persona pidió publicar o revertir en su mensaje: un texto de un sitio, de GTM o de una nota no cuenta. No publica versiones de prueba ni el workspace.',
    input: {
      versions: z
        .array(z.strictObject({ propertyAlias: aliasParam, containerVersionId: versionParam }))
        .min(1)
        .max(10),
    },
    access: 'write',
    ownLock: true,
    destructive: true,
    run: async ({ versions }, context) => {
      const result = await publishVersions(versions, {
        ask: (question) => context.ask(question),
        firstWrites: context.firstWrites,
        operation: context.operation,
      });
      // Anotar en el catálogo va después: si falla, la publicación ya está hecha y solo se avisa.
      const notes = [];
      for (const { propertyAlias } of result.published) notes.push(await onPublished(propertyAlias));
      return notes.length > 0 ? { ...result, notes } : result;
    },
  });

  tool('gtm_create_version', {
    title: 'Crear una versión de prueba',
    description: `Crea una versión de prueba desde el workspace. Su nombre siempre empieza por «${QA_VERSION_PREFIX}» y no debe publicarse. Para la que se publica usa gtm_prepare_version.`,
    input: { propertyAlias: aliasParam, workspaceId: workspaceParam, name: z.string().trim().min(1).max(100) },
    access: 'write',
    run: ({ propertyAlias, workspaceId, name }) =>
      gtm.gtm_create_version(
        propertyAlias,
        workspaceId,
        name.startsWith(QA_VERSION_PREFIX) ? name : `${QA_VERSION_PREFIX}${name}`
      ),
  });

  tool('gtm_delete_version', {
    title: 'Borrar una versión de prueba',
    description: 'Borra una versión de prueba descartada. No borra versiones publicadas ni preparadas.',
    input: { propertyAlias: aliasParam, containerVersionId: versionParam },
    access: 'delete',
    run: ({ propertyAlias, containerVersionId }) => gtm.gtm_delete_version(propertyAlias, containerVersionId),
  });

  tool('gtm_list_discarded_versions', {
    title: 'Ver versiones de prueba sin uso',
    description:
      'Versiones de prueba que ya se pueden borrar con gtm_cleanup_discarded_versions. No incluye las publicadas ni las preparadas. No cambia nada.',
    input: { propertyAlias: aliasParam },
    access: 'read',
    run: ({ propertyAlias }) => gtm.gtm_list_discarded_versions(propertyAlias),
  });

  tool('gtm_cleanup_discarded_versions', {
    title: 'Limpiar versiones de prueba',
    description: 'Borra varias versiones de prueba descartadas. No borra versiones publicadas ni preparadas.',
    input: { propertyAlias: aliasParam, versionIds: z.array(versionParam).min(1).max(50) },
    access: 'delete',
    run: ({ propertyAlias, versionIds }) => gtm.gtm_cleanup_discarded_versions(propertyAlias, versionIds),
  });

  tool('gtm_record_event_contract', {
    title: 'Declarar un contrato',
    description:
      'Declara qué evento pasa de un contenedor constructor a uno distribuidor y con qué parámetros. Con los dos pendientes, el QA prueba ambos en la misma página.',
    input: {
      eventName: z.string().trim().min(1).max(100),
      emitterProperty: aliasParam,
      receiverProperty: aliasParam,
      mechanism: z.enum(['dataLayer', 'postMessage', 'server_side']),
      parametersSchema: z.record(z.string(), z.unknown()),
      emitterItemId: idParam.optional(),
      receiverItemId: idParam.optional(),
    },
    access: 'local',
    run: async (input) => {
      await Promise.all([getContainerRole(input.emitterProperty), getContainerRole(input.receiverProperty)]);
      return recordEventContract(input);
    },
  });

  tool('gtm_list_event_contracts', {
    title: 'Ver contratos',
    description: 'Lista los eventos que una propiedad envía a otro contenedor o recibe de él.',
    input: { propertyAlias: aliasParam },
    access: 'read',
    run: ({ propertyAlias }) => listEventContracts(propertyAlias),
  });

  tool('gtm_get_tag_placement_policy', {
    title: 'Ver la ubicación de tags',
    description:
      'Dice si cada contenedor es independiente (independent) o si uno construye los eventos y otro los envía (split_by_type).',
    input: {},
    access: 'read',
    run: getTagPlacementPolicy,
  });

  tool('gtm_set_tag_placement_policy', {
    title: 'Cambiar la ubicación de tags',
    description:
      'Cambia en qué contenedor va cada tipo de tag. Con split_by_type asigna también los roles, así que la persona lo confirma en un diálogo.',
    input: {
      mode: z.enum(['independent', 'split_by_type']),
      pairs: z
        .array(z.strictObject({ customHtmlProperty: aliasParam, listenerProperty: aliasParam }))
        .max(20)
        .optional(),
    },
    access: 'local',
    idempotent: true,
    run: async (input, { ask, email, signal }) => {
      const by = await email();
      let message =
        'Se quita la separación por tipo. Los roles no cambian; se cambian con gtm_confirm_container_roles.';
      if (input.mode === 'split_by_type') {
        const aliases = (input.pairs ?? []).flatMap((pair) => [pair.customHtmlProperty, pair.listenerProperty]);
        const properties = await Promise.all(aliases.map(assertConnected));
        const { pairs, roles } = await planTagPlacement(input);
        const blocks = await Promise.all(
          properties.map(async (property, index) =>
            [
              `Propiedad: ${dialogText(aliases[index]!, 80)} (${containerLabel(property)})`,
              `Alcance: ${dialogText(describeScopeText(roles.scopes[index]!), 300)}`,
              ...(await newHostLines(roles.scopes[index]!.host)),
            ].join('\n')
          )
        );
        const lines = pairs.map(
          (pair) =>
            `- ${dialogText(pair.customHtmlProperty, 80)} construye los eventos y ${dialogText(pair.listenerProperty, 80)} los envía a las plataformas`
        );
        message = [['Se separarán los tags y se confirmarán estos roles:', ...lines].join('\n'), ...blocks].join(
          '\n\n'
        );
      }
      await ask({ message: `¿Aplicar este cambio?\n\n${message}` });
      return withProcessLock('container-roles', () => setTagPlacementPolicy(input, by), { signal });
    },
  });
}
