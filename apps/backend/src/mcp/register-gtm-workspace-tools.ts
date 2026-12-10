/**
 * Registro de las herramientas gtm_* de workspace y entidades (lectura, creación, edición, borrado, pausa y adopción).
 * Se llama desde createGtmMcpServer (./server.ts), en el mismo orden de siempre.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import * as gtmTools from './tools/gtm.tools.js';
import {
  credentialSchema,
  entityTypeSchema,
  tagConfigSchema,
  triggerConfigSchema,
  variableConfigSchema,
} from './schemas.js';
import { safeRun } from './safe-run.js';

export function registerGtmWorkspaceTools(server: McpServer): void {
  server.registerTool(
    'gtm_list_workspace_elements',
    {
      description: 'Lista los tags, triggers y variables del workspace activo.',
      inputSchema: { propertyAlias: z.string(), workspaceId: z.string(), credential: credentialSchema },
    },
    ({ propertyAlias, workspaceId, credential }) =>
      safeRun('gtm_list_workspace_elements', () =>
        gtmTools.gtm_list_workspace_elements(propertyAlias, workspaceId, credential)
      )
  );

  server.registerTool(
    'gtm_scan_existing_container',
    {
      description:
        'Cuenta tags/triggers/variables ya existentes en el contenedor. No los marca como gestionados por el agente ni los modifica.',
      inputSchema: { propertyAlias: z.string(), credential: credentialSchema },
    },
    ({ propertyAlias, credential }) =>
      safeRun('gtm_scan_existing_container', () => gtmTools.gtm_scan_existing_container(propertyAlias, credential))
  );

  server.registerTool(
    'gtm_get_or_create_active_workspace',
    {
      description: 'Obtiene el workspace de trabajo activo de la propiedad, creando uno si todavía no existe.',
      inputSchema: { propertyAlias: z.string(), credential: credentialSchema },
    },
    ({ propertyAlias, credential }) =>
      safeRun('gtm_get_or_create_active_workspace', () =>
        gtmTools.gtm_get_or_create_active_workspace(propertyAlias, credential)
      )
  );

  server.registerTool(
    'gtm_create_isolated_workspace',
    {
      description:
        'Escape hatch bajo petición explícita: crea un workspace nuevo y aislado del acumulado por defecto (ver ARCHITECTURE.md sección 5.3), para poder aprobar/publicar ese cambio de forma independiente.',
      inputSchema: { propertyAlias: z.string(), name: z.string(), reason: z.string(), credential: credentialSchema },
    },
    ({ propertyAlias, name, reason, credential }) =>
      safeRun('gtm_create_isolated_workspace', () =>
        gtmTools.gtm_create_isolated_workspace(propertyAlias, name, reason, credential)
      )
  );

  server.registerTool(
    'gtm_find_entity_by_name',
    {
      description:
        'Busca una entidad existente por nombre para reutilizarla. Nunca adivina ante ambigüedad: si hay varias coincidencias parecidas, hay que desambiguar antes de crear nada.',
      inputSchema: {
        propertyAlias: z.string(),
        workspaceId: z.string(),
        type: entityTypeSchema,
        nameQuery: z.string(),
        credential: credentialSchema,
      },
    },
    ({ propertyAlias, workspaceId, type, nameQuery, credential }) =>
      safeRun('gtm_find_entity_by_name', () =>
        gtmTools.gtm_find_entity_by_name(propertyAlias, workspaceId, type, nameQuery, credential)
      )
  );

  server.registerTool(
    'gtm_create_trigger',
    {
      description:
        'Crea un trigger nuevo en el workspace. Queda en la carpeta del agente y registrado como entidad gestionada (el nombre no lleva prefijo). Admite los activadores nativos de GTM (click, linkClick, formSubmission, elementVisibility, scrollDepth, historyChange, timer) con sus condiciones; valida selectores y condiciones antes de escribir y habilita solas las variables integradas que usen las condiciones.',
      inputSchema: {
        propertyAlias: z.string(),
        workspaceId: z.string(),
        config: triggerConfigSchema,
        credential: credentialSchema,
      },
    },
    ({ propertyAlias, workspaceId, config, credential }) =>
      safeRun('gtm_create_trigger', () => gtmTools.gtm_create_trigger(propertyAlias, workspaceId, config, credential))
  );

  server.registerTool(
    'gtm_update_trigger',
    {
      description:
        'Edita un trigger existente (parche parcial con la misma forma que gtm_create_trigger). Lo que no mandes se conserva; si cambias el tipo, se descartan los campos propios del tipo anterior. Antes de crear un trigger nuevo, revisa si ya hay uno equivalente y reúsalo o ajústalo con esta herramienta.',
      inputSchema: {
        propertyAlias: z.string(),
        workspaceId: z.string(),
        triggerId: z.string(),
        patch: triggerConfigSchema.partial(),
        credential: credentialSchema,
      },
    },
    ({ propertyAlias, workspaceId, triggerId, patch, credential }) =>
      safeRun('gtm_update_trigger', () => gtmTools.gtm_update_trigger(propertyAlias, workspaceId, triggerId, patch, credential))
  );

  server.registerTool(
    'gtm_enable_built_in_variables',
    {
      description:
        'Habilita variables integradas de GTM en el workspace (estilo nativo): por ejemplo Click Element, Click Classes, Click ID, Click Text, Click URL, Form ID, Form Classes, Page Path, Page URL, Scroll Depth Threshold, Percent Visible. Acepta el nombre que va entre {{ }} o el tipo de la API (clickText). Es idempotente: las que ya estaban habilitadas se informan en alreadyEnabled. Úsala antes de crear un tag cuyos parámetros lean una integrada (por ejemplo {{Click Text}}).',
      inputSchema: {
        propertyAlias: z.string(),
        workspaceId: z.string(),
        types: z.array(z.string().min(1).max(60)).min(1).max(30),
        credential: credentialSchema,
      },
    },
    ({ propertyAlias, workspaceId, types, credential }) =>
      safeRun('gtm_enable_built_in_variables', () =>
        gtmTools.gtm_enable_built_in_variables(propertyAlias, workspaceId, types, credential)
      )
  );

  server.registerTool(
    'gtm_detect_tagging_style',
    {
      description:
        'Solo lectura. Dice cómo está etiquetado el contenedor en su versión publicada: si tiene el SDK de tracking, cuántos eventos usan el SDK, cuántos usan el estilo nativo (etiqueta de la plataforma con activador de GTM) y ejemplos de esos eventos nativos, más los estilos que la propiedad admite (allowedStyles). Úsala cuando la propiedad admite los dos estilos para decidir con cuál construir un evento.',
      inputSchema: {
        propertyAlias: z.string(),
        credential: credentialSchema,
      },
    },
    ({ propertyAlias, credential }) =>
      safeRun('gtm_detect_tagging_style', () => gtmTools.gtm_detect_tagging_style(propertyAlias, credential))
  );

  server.registerTool(
    'gtm_create_variable',
    {
      description:
        'Crea una variable nueva en el workspace. Queda en la carpeta del agente y registrada como entidad gestionada (el nombre no lleva prefijo). Para que un tag de plataforma (GA4, Meta, TikTok, Bing, Clarity) lea un dato del evento se usa una Data Layer Variable (type "v", parameter name "event_data.<parámetro>", dataLayerVersion "2"), que después el tag referencia como {{DataLayer - <parámetro>}}. Antes de crearla, busca si ya existe (gtm_find_entity_by_name / gtm_list_workspace_elements) y reúsala.',
      inputSchema: {
        propertyAlias: z.string(),
        workspaceId: z.string(),
        config: variableConfigSchema,
        credential: credentialSchema,
      },
    },
    ({ propertyAlias, workspaceId, config, credential }) =>
      safeRun('gtm_create_variable', () => gtmTools.gtm_create_variable(propertyAlias, workspaceId, config, credential))
  );

  server.registerTool(
    'gtm_create_tag',
    {
      description:
        'Crea un tag nuevo en el workspace. Queda en la carpeta del agente y registrado como entidad gestionada (el nombre no lleva prefijo).',
      inputSchema: {
        propertyAlias: z.string(),
        workspaceId: z.string(),
        config: tagConfigSchema,
        credential: credentialSchema,
      },
    },
    ({ propertyAlias, workspaceId, config, credential }) =>
      safeRun('gtm_create_tag', () => gtmTools.gtm_create_tag(propertyAlias, workspaceId, config, credential))
  );

  server.registerTool(
    'gtm_update_tag',
    {
      description: 'Actualiza campos puntuales de un tag existente (patch parcial).',
      inputSchema: {
        propertyAlias: z.string(),
        workspaceId: z.string(),
        tagId: z.string(),
        patch: tagConfigSchema.partial(),
        credential: credentialSchema,
      },
    },
    ({ propertyAlias, workspaceId, tagId, patch, credential }) =>
      safeRun('gtm_update_tag', () => gtmTools.gtm_update_tag(propertyAlias, workspaceId, tagId, patch, credential))
  );

  server.registerTool(
    'gtm_delete_tag',
    {
      description:
        'Borra un tag del workspace definitivamente. No pasa por QA: un borrado nunca necesita validación de navegador — va directo a Aprobación.',
      inputSchema: {
        propertyAlias: z.string(),
        workspaceId: z.string(),
        tagId: z.string(),
        credential: credentialSchema,
      },
    },
    ({ propertyAlias, workspaceId, tagId, credential }) =>
      safeRun('gtm_delete_tag', async () => {
        await gtmTools.gtm_delete_tag(propertyAlias, workspaceId, tagId, credential);
        return { deleted: true };
      })
  );

  server.registerTool(
    'gtm_delete_trigger',
    {
      description:
        'Borra un trigger del workspace. Falla si algún tag todavía lo referencia (firingTriggerId) — en ese caso, primero saca esa referencia con gtm_update_tag y recién ahí bórralo. No pasa por QA: va directo a Aprobación.',
      inputSchema: {
        propertyAlias: z.string(),
        workspaceId: z.string(),
        triggerId: z.string(),
        credential: credentialSchema,
      },
    },
    ({ propertyAlias, workspaceId, triggerId, credential }) =>
      safeRun('gtm_delete_trigger', async () => {
        await gtmTools.gtm_delete_trigger(propertyAlias, workspaceId, triggerId, credential);
        return { deleted: true };
      })
  );

  server.registerTool(
    'gtm_delete_variable',
    {
      description:
        'Borra una variable del workspace. Falla si algún tag todavía la referencia ({{nombre}} en sus parámetros) — en ese caso, primero saca esa referencia con gtm_update_tag y recién ahí bórrala. No pasa por QA: va directo a Aprobación.',
      inputSchema: {
        propertyAlias: z.string(),
        workspaceId: z.string(),
        variableId: z.string(),
        credential: credentialSchema,
      },
    },
    ({ propertyAlias, workspaceId, variableId, credential }) =>
      safeRun('gtm_delete_variable', async () => {
        await gtmTools.gtm_delete_variable(propertyAlias, workspaceId, variableId, credential);
        return { deleted: true };
      })
  );

  server.registerTool(
    'gtm_pause_tag',
    {
      description:
        'Pausa un tag existente — el truco de publicación parcial (ver ARCHITECTURE.md 12.4): queda presente pero inerte en la versión que se publica. `reason` es obligatorio: en lenguaje simple, por qué se pausó (ej. "el evento no llegó al dataLayer tras 3 intentos") — se muestra en el Panel de aprobación.',
      inputSchema: {
        propertyAlias: z.string(),
        workspaceId: z.string(),
        tagId: z.string(),
        reason: z.string(),
        credential: credentialSchema,
      },
    },
    ({ propertyAlias, workspaceId, tagId, reason, credential }) =>
      safeRun('gtm_pause_tag', async () => {
        await gtmTools.gtm_pause_tag(propertyAlias, workspaceId, tagId, reason, credential);
        return { paused: true };
      })
  );

  server.registerTool(
    'gtm_unpause_tag',
    {
      description: 'Reactiva un tag pausado previamente.',
      inputSchema: {
        propertyAlias: z.string(),
        workspaceId: z.string(),
        tagId: z.string(),
        credential: credentialSchema,
      },
    },
    ({ propertyAlias, workspaceId, tagId, credential }) =>
      safeRun('gtm_unpause_tag', async () => {
        await gtmTools.gtm_unpause_tag(propertyAlias, workspaceId, tagId, credential);
        return { paused: false };
      })
  );

  server.registerTool(
    'gtm_adopt_entity',
    {
      description:
        'Adopta una entidad preexistente bajo gestión del agente: la renombra con el prefijo [Agent] si no lo tiene, la mueve a la carpeta del agente y la registra. Siempre explícito, nunca automático.',
      inputSchema: {
        propertyAlias: z.string(),
        workspaceId: z.string(),
        entityType: entityTypeSchema,
        entityId: z.string(),
        credential: credentialSchema,
      },
    },
    ({ propertyAlias, workspaceId, entityType, entityId, credential }) =>
      safeRun('gtm_adopt_entity', async () => {
        await gtmTools.gtm_adopt_entity(propertyAlias, workspaceId, entityType, entityId, credential);
        return { adopted: true };
      })
  );
}
