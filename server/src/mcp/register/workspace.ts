import { z } from 'zod';
import { checkImpact } from '../../audit/impact.js';
import { cleanupDeletedManagedEntities, findUnmanagedAgentEntities } from '../../gtm/folder-sync.js';
import { entityTypeSchema, tagConfigSchema, triggerConfigSchema, variableConfigSchema } from '../schemas.js';
import { AppError } from '../../lib/errors.js';
import { aliasParam, idParam, pageParams, paginate, workspaceParam, type Registrar } from '../tool.js';
import * as gtm from '../tools/gtm.tools.js';

const inWorkspace = { propertyAlias: aliasParam, workspaceId: workspaceParam };

export function registerWorkspaceTools(tool: Registrar): void {
  tool('gtm_list_workspace_elements', {
    title: 'Ver el workspace',
    description:
      'Lista los tags, triggers y variables del workspace, en resumen y por páginas. Filtra con type y search (palabras del nombre o del tipo). Con id y type devuelve uno solo, con toda su configuración.',
    input: {
      ...inWorkspace,
      type: entityTypeSchema.optional(),
      search: z.string().trim().min(1).max(200).optional(),
      id: idParam.optional(),
      ...pageParams,
    },
    access: 'read',
    run: async ({ propertyAlias, workspaceId, type, search, id, ...page }) => {
      if (id === undefined)
        return paginate(await gtm.gtm_list_workspace_elements(propertyAlias, workspaceId, { type, search }), page);
      // GTM repite el mismo número en un tag, un trigger y una variable.
      if (!type) throw new AppError('VALIDATION_ERROR', 'Con id indica también type: tag, trigger o variable.');
      return gtm.readWorkspaceElement(propertyAlias, workspaceId, type, id);
    },
  });

  tool('gtm_scan_existing_container', {
    title: 'Contar lo que ya existe',
    description: 'Cuenta los tags, triggers y variables que ya había. No los modifica ni los pone bajo gestión.',
    input: { propertyAlias: aliasParam },
    access: 'read',
    run: ({ propertyAlias }) => gtm.gtm_scan_existing_container(propertyAlias),
  });

  tool('gtm_find_entity_by_name', {
    title: 'Buscar por nombre',
    description:
      'Busca una entidad para reutilizarla antes de crear otra. Si hay varias parecidas, pregunta a la persona cuál es: nunca elijas por ella.',
    input: { ...inWorkspace, type: entityTypeSchema, nameQuery: z.string().min(1).max(200) },
    access: 'read',
    run: ({ propertyAlias, workspaceId, type, nameQuery }) =>
      gtm.gtm_find_entity_by_name(propertyAlias, workspaceId, type, nameQuery),
  });

  tool('gtm_detect_tagging_style', {
    title: 'Ver cómo está etiquetado',
    description:
      'Dice cómo está etiquetado lo publicado: si carga el SDK, cuántos eventos usan cada estilo, ejemplos nativos y los estilos que admite la propiedad (allowedStyles). Úsala para decidir con cuál construir un evento.',
    input: { propertyAlias: aliasParam },
    access: 'read',
    run: ({ propertyAlias }) => gtm.gtm_detect_tagging_style(propertyAlias),
  });

  tool('gtm_sync_agent_folder', {
    title: 'Revisar la carpeta del agente',
    description:
      'Muestra lo que alguien movió a mano a la carpeta del agente en GTM (se incorpora con gtm_adopt_entity) y olvida lo que ya se borró allí.',
    input: inWorkspace,
    access: 'local',
    destructive: true,
    idempotent: true,
    run: async ({ propertyAlias, workspaceId }) => ({
      forgotten: await cleanupDeletedManagedEntities(propertyAlias, workspaceId),
      discovered: await findUnmanagedAgentEntities(propertyAlias, workspaceId),
    }),
  });

  tool('gtm_check_impact', {
    title: 'Ver qué se afecta',
    description:
      'Dice qué se afecta al borrar, pausar o editar un tag, un trigger o una variable: qué lo usa, qué tags y eventos alcanza, cuáles están publicados, cuáles se vigilan y qué otra propiedad los usa. Llámala antes de mostrar el plan. No cambia nada.',
    input: {
      ...inWorkspace,
      entityType: entityTypeSchema,
      entityId: idParam,
      deletingWith: z
        .array(z.strictObject({ entityType: entityTypeSchema, entityId: idParam }))
        .max(200)
        .optional()
        .describe('Lo demás que se borra en el mismo pedido: no cuenta como algo que todavía lo usa.'),
    },
    access: 'read',
    run: ({ propertyAlias, workspaceId, entityType, entityId, deletingWith }) =>
      checkImpact(propertyAlias, workspaceId, entityType, entityId, deletingWith),
  });

  tool('gtm_get_or_create_active_workspace', {
    title: 'Usar el workspace de trabajo',
    description: 'Devuelve el workspace donde se acumulan los cambios. Lo crea si todavía no existe.',
    input: { propertyAlias: aliasParam },
    access: 'write',
    idempotent: true,
    run: ({ propertyAlias }) => gtm.gtm_get_or_create_active_workspace(propertyAlias),
  });

  tool('gtm_create_isolated_workspace', {
    title: 'Crear un workspace aparte',
    description: 'Crea un workspace separado para publicar un cambio por su cuenta. Solo si la persona lo pide.',
    input: {
      propertyAlias: aliasParam,
      name: z.string().trim().min(1).max(100),
      reason: z.string().trim().min(1).max(300),
    },
    access: 'write',
    run: ({ propertyAlias, name, reason }) => gtm.gtm_create_isolated_workspace(propertyAlias, name, reason),
  });

  tool('gtm_get_workspace_status', {
    title: 'Ver si está al día',
    description: 'Dice si el workspace está al día con lo publicado y qué conflictos tiene.',
    input: inWorkspace,
    access: 'read',
    run: ({ propertyAlias, workspaceId }) => gtm.gtm_get_workspace_status(propertyAlias, workspaceId),
  });

  tool('gtm_sync_workspace', {
    title: 'Actualizar el workspace',
    description: 'Trae lo publicado al workspace. Puede dejar conflictos por resolver.',
    input: inWorkspace,
    access: 'write',
    idempotent: true,
    run: ({ propertyAlias, workspaceId }) => gtm.gtm_sync_workspace(propertyAlias, workspaceId),
  });

  tool('gtm_resolve_conflict', {
    title: 'Resolver un conflicto',
    description:
      "Elige qué versión de una entidad conservar. 'workspace' deja el cambio propio y 'latest' deja lo publicado; la otra se pierde. Explica las dos opciones a la persona y espera su decisión.",
    input: { ...inWorkspace, entityType: entityTypeSchema, entityId: idParam, favor: z.enum(['workspace', 'latest']) },
    access: 'write',
    destructive: true,
    run: ({ propertyAlias, workspaceId, entityType, entityId, favor }) =>
      gtm.gtm_resolve_conflict(propertyAlias, workspaceId, entityType, entityId, favor),
  });

  tool('gtm_create_trigger', {
    title: 'Crear un trigger',
    description:
      'Crea un trigger en el workspace. Busca antes uno equivalente y reutilízalo. Admite los tipos nativos (click, linkClick, formSubmission, elementVisibility, scrollDepth, historyChange, timer), valida selectores y condiciones, y habilita solas las variables integradas que use.',
    input: { ...inWorkspace, config: triggerConfigSchema },
    access: 'write',
    run: ({ propertyAlias, workspaceId, config }) => gtm.gtm_create_trigger(propertyAlias, workspaceId, config),
  });

  tool('gtm_update_trigger', {
    title: 'Editar un trigger',
    description:
      'Cambia solo lo que mandas en patch y conserva lo demás. Afecta a todos los tags que lo usan: míralos antes con gtm_check_impact. Si cambias el tipo, se descartan los campos del tipo anterior.',
    input: { ...inWorkspace, triggerId: idParam, patch: triggerConfigSchema.partial() },
    access: 'write',
    run: ({ propertyAlias, workspaceId, triggerId, patch }) =>
      gtm.gtm_update_trigger(propertyAlias, workspaceId, triggerId, patch),
  });

  tool('gtm_enable_built_in_variables', {
    title: 'Habilitar variables integradas',
    description:
      'Habilita variables integradas de GTM: Click Text, Click Element, Form ID, Page Path, Scroll Depth Threshold y las demás. Acepta el nombre que va entre {{ }} o el tipo de la API. Úsala antes de crear un tag que las lea.',
    input: { ...inWorkspace, types: z.array(z.string().min(1).max(60)).min(1).max(30) },
    access: 'write',
    idempotent: true,
    run: ({ propertyAlias, workspaceId, types }) =>
      gtm.gtm_enable_built_in_variables(propertyAlias, workspaceId, types),
  });

  tool('gtm_create_variable', {
    title: 'Crear una variable',
    description:
      "Crea una variable. Para leer un dato del evento usa la de capa de datos (type 'v', name 'event_data.<parámetro>', dataLayerVersion '2') y referénciala como {{DataLayer - <parámetro>}}. Busca antes si ya existe.",
    input: { ...inWorkspace, config: variableConfigSchema },
    access: 'write',
    run: ({ propertyAlias, workspaceId, config }) => gtm.gtm_create_variable(propertyAlias, workspaceId, config),
  });

  tool('gtm_update_variable', {
    title: 'Editar una variable',
    description:
      'Cambia solo lo que mandas en patch (name, type, parameter) y conserva lo demás. Si cambias el tipo, se descartan los parámetros del anterior. Devuelve la variable y usedBy, quién la lee. No renombra una variable en uso, porque GTM no actualiza las referencias {{nombre}}. Lo que la lee vuelve a necesitar QA.',
    input: { ...inWorkspace, variableId: idParam, patch: variableConfigSchema.partial() },
    access: 'write',
    run: ({ propertyAlias, workspaceId, variableId, patch }) =>
      gtm.gtm_update_variable(propertyAlias, workspaceId, variableId, patch),
  });

  tool('gtm_create_tag', {
    title: 'Crear un tag',
    description:
      'Crea un tag en el workspace, en la carpeta del agente. Después regístralo con gtm_register_pending_item para que pase por el QA.',
    input: { ...inWorkspace, config: tagConfigSchema },
    access: 'write',
    run: ({ propertyAlias, workspaceId, config }) => gtm.gtm_create_tag(propertyAlias, workspaceId, config),
  });

  tool('gtm_update_tag', {
    title: 'Editar un tag',
    description:
      'Cambia solo lo que mandas en patch. No modifiques un tag que ya existía sin que la persona lo pida. Si cambia su configuración, vuelve a registrarlo para el QA.',
    input: { ...inWorkspace, tagId: idParam, patch: tagConfigSchema.partial() },
    access: 'write',
    run: ({ propertyAlias, workspaceId, tagId, patch }) => gtm.gtm_update_tag(propertyAlias, workspaceId, tagId, patch),
  });

  tool('gtm_pause_tag', {
    title: 'Pausar un tag',
    description: 'Pausa un tag: queda en la versión, pero no se activa. reason explica en una frase por qué.',
    input: { ...inWorkspace, tagId: idParam, reason: z.string().trim().min(3).max(300) },
    access: 'write',
    idempotent: true,
    run: ({ propertyAlias, workspaceId, tagId, reason }) =>
      gtm.gtm_pause_tag(propertyAlias, workspaceId, tagId, reason),
  });

  tool('gtm_unpause_tag', {
    title: 'Reactivar un tag',
    description: 'Reactiva un tag en pausa.',
    input: { ...inWorkspace, tagId: idParam },
    access: 'write',
    idempotent: true,
    run: ({ propertyAlias, workspaceId, tagId }) => gtm.gtm_unpause_tag(propertyAlias, workspaceId, tagId),
  });

  tool('gtm_delete_elements', {
    title: 'Borrar elementos',
    description:
      'Borra del workspace tags, triggers y variables. Manda en una sola llamada todo lo que se va a borrar, también de varias propiedades (hasta 50; si son más, por partes): la persona confirma la lista completa en un diálogo. Lo que todavía se usa fuera de la lista queda sin borrar. El sitio no cambia hasta que se publique una versión.',
    input: {
      elements: z
        .array(
          z.strictObject({
            propertyAlias: aliasParam,
            workspaceId: workspaceParam,
            type: entityTypeSchema,
            id: idParam,
          })
        )
        .min(1)
        .max(50),
    },
    access: 'delete',
    ownLock: true,
    run: ({ elements }, context) =>
      gtm.deleteElements(elements, {
        ask: (question) => context.ask(question),
        firstWrites: context.firstWrites,
        operation: context.operation,
      }),
  });

  tool('gtm_discard_changes', {
    title: 'Descartar cambios',
    description:
      'Deja tags, triggers y variables del workspace como están publicados, también si ya se probaron: deshace lo editado y recupera lo borrado que no entró en otra versión. Manda toda la lista en una llamada (hasta 50): la persona la confirma en un diálogo. Lo nuevo que nunca se publicó no entra: se borra con gtm_delete_elements. Lo editado que el plugin no gestiona tampoco. El sitio no cambia.',
    input: {
      ...inWorkspace,
      elements: z
        .array(z.strictObject({ type: entityTypeSchema, id: idParam }))
        .min(1)
        .max(50),
    },
    access: 'delete',
    ownConfirmation: true,
    run: ({ propertyAlias, workspaceId, elements }, context) =>
      gtm.discardChanges(propertyAlias, workspaceId, elements, {
        ask: (question) => context.ask(question),
        firstWrites: context.firstWrites,
        operation: context.operation,
      }),
  });

  tool('gtm_delete_workspace', {
    title: 'Borrar un workspace',
    description:
      'Borra un workspace con sus cambios sin publicar, que se pierden. La persona lo confirma en un diálogo que los lista. Nunca borra el predeterminado de GTM ni el único que hay. El sitio no cambia.',
    input: inWorkspace,
    access: 'delete',
    ownConfirmation: true,
    run: ({ propertyAlias, workspaceId }, context) =>
      gtm.deleteWorkspace(propertyAlias, workspaceId, {
        ask: (question) => context.ask(question),
        firstWrites: context.firstWrites,
        signal: context.signal,
      }),
  });

  tool('gtm_organize_folder', {
    title: 'Ordenar en una carpeta',
    description:
      'Mueve tags, triggers y variables a una carpeta del workspace y la crea si falta (hasta 100 por llamada). No cambia lo que miden ni pide otra prueba. La carpeta del plugin solo admite lo que el plugin ya gestiona.',
    input: {
      ...inWorkspace,
      folderName: z.string().trim().min(1).max(100),
      elements: z
        .array(z.strictObject({ type: entityTypeSchema, id: idParam }))
        .min(1)
        .max(100),
    },
    access: 'write',
    idempotent: true,
    run: ({ propertyAlias, workspaceId, folderName, elements }) =>
      gtm.organizeFolder(propertyAlias, workspaceId, folderName, elements),
  });

  tool('gtm_adopt_entity', {
    title: 'Poner bajo gestión',
    description:
      'Pone bajo gestión del plugin algo que ya existía y lo mueve a su carpeta. No cambia su configuración ni su nombre. Desde ahí se puede editar y necesita pasar el QA. Solo si la persona lo pide.',
    input: { ...inWorkspace, entityType: entityTypeSchema, entityId: idParam },
    access: 'write',
    idempotent: true,
    run: ({ propertyAlias, workspaceId, entityType, entityId }) =>
      gtm.gtm_adopt_entity(propertyAlias, workspaceId, entityType, entityId),
  });

  tool('gtm_validate_custom_html', {
    title: 'Revisar un HTML personalizado',
    description:
      'Revisa la sintaxis, que el JavaScript sea ES5 estricto y los patrones peligrosos (eval, document.write, innerHTML, new Function) antes de guardar. No reemplaza la revisión de una persona.',
    input: { html: z.string().max(100_000) },
    access: 'read',
    run: ({ html }) => gtm.gtm_validate_custom_html(html),
  });
}
