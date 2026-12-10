/**
 * Registro de las herramientas gtm_* de versiones, publicación, catálogo y sincronización del workspace.
 * Se llama desde createGtmMcpServer (./server.ts), en el mismo orden de siempre.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import * as gtmTools from './tools/gtm.tools.js';
import { credentialSchema } from './schemas.js';
import { safeRun } from './safe-run.js';

export function registerGtmVersionTools(server: McpServer): void {
  server.registerTool(
    'gtm_create_version',
    {
      description: 'Crea una versión real del contenedor a partir del workspace. No publica nada.',
      inputSchema: {
        propertyAlias: z.string(),
        workspaceId: z.string(),
        name: z.string(),
        credential: credentialSchema,
      },
    },
    ({ propertyAlias, workspaceId, name, credential }) =>
      safeRun('gtm_create_version', () => gtmTools.gtm_create_version(propertyAlias, workspaceId, name, credential))
  );

  server.registerTool(
    'gtm_delete_version',
    {
      description: 'Borra una versión de intento de QA ya descartada. No afecta la versión publicada.',
      inputSchema: { propertyAlias: z.string(), containerVersionId: z.string(), credential: credentialSchema },
    },
    ({ propertyAlias, containerVersionId, credential }) =>
      safeRun('gtm_delete_version', async () => {
        await gtmTools.gtm_delete_version(propertyAlias, containerVersionId, credential);
        return { deleted: true };
      })
  );

  server.registerTool(
    'gtm_cleanup_discarded_versions',
    {
      description: 'Borra varias versiones de intento de QA descartadas en un lote.',
      inputSchema: { propertyAlias: z.string(), versionIds: z.array(z.string()), credential: credentialSchema },
    },
    ({ propertyAlias, versionIds, credential }) =>
      safeRun('gtm_cleanup_discarded_versions', async () => {
        await gtmTools.gtm_cleanup_discarded_versions(propertyAlias, versionIds, credential);
        return { cleaned: true };
      })
  );

  server.registerTool(
    'gtm_publish_version',
    {
      description:
        'Publica una versión real a producción. SOLO tras verificación server-side del approvalRecordId contra una aprobación humana real — nunca confía en este parámetro tal como llega.',
      inputSchema: { propertyAlias: z.string(), containerVersionId: z.string(), approvalRecordId: z.string() },
    },
    ({ propertyAlias, containerVersionId, approvalRecordId }) =>
      safeRun('gtm_publish_version', () =>
        gtmTools.gtm_publish_version(propertyAlias, containerVersionId, approvalRecordId)
      )
  );

  server.registerTool(
    'gtm_rollback_to_version',
    {
      description:
        'Revierte producción a una versión ya publicada anteriormente. SOLO tras verificación server-side del approvalRecordId — no repite el ciclo de QA, pero exige la misma aprobación humana explícita.',
      inputSchema: { propertyAlias: z.string(), targetVersionId: z.string(), approvalRecordId: z.string() },
    },
    ({ propertyAlias, targetVersionId, approvalRecordId }) =>
      safeRun('gtm_rollback_to_version', () =>
        gtmTools.gtm_rollback_to_version(propertyAlias, targetVersionId, approvalRecordId)
      )
  );

  const catalogFiltersSchema = z.object({
    propertyAlias: z.string().optional(),
    status: z.enum(['active', 'rolled_back']).optional(),
    sinceDate: z.string().optional(),
    untilDate: z.string().optional(),
    search: z.string().optional(),
    // Lo completa el servidor con quien conversa; cualquier valor del modelo se reemplaza.
    ownerId: z.string().optional(),
  });

  server.registerTool(
    'gtm_export_catalog',
    {
      description:
        'Exporta un snapshot puntual (no sincronizado) del catálogo de eventos publicados a .xlsx o .csv, con filtros opcionales por propiedad/estado/rango de fecha/búsqueda por nombre de evento.',
      inputSchema: { filters: catalogFiltersSchema, format: z.enum(['xlsx', 'csv']) },
    },
    ({ filters, format }) => safeRun('gtm_export_catalog', () => gtmTools.gtm_export_catalog(filters, format))
  );

  server.registerTool(
    'gtm_query_catalog',
    {
      description:
        'Devuelve las filas del catálogo de eventos publicados (evento, tag, trigger, condición, parámetros, estado, propiedad) para responder preguntas sobre lo publicado directamente en el chat, sin generar un archivo. Mismos filtros opcionales que gtm_export_catalog.',
      inputSchema: { filters: catalogFiltersSchema },
    },
    ({ filters }) => safeRun('gtm_query_catalog', () => gtmTools.gtm_query_catalog(filters))
  );

  server.registerTool(
    'gtm_get_workspace_status',
    {
      description:
        'Verifica si el workspace está en sincronía con la versión base del contenedor antes de crear una versión (ver ARCHITECTURE.md sección 9). Si hay conflictos, hay que resolverlos con gtm_resolve_conflict antes de continuar.',
      inputSchema: { propertyAlias: z.string(), workspaceId: z.string(), credential: credentialSchema },
    },
    ({ propertyAlias, workspaceId, credential }) =>
      safeRun('gtm_get_workspace_status', () =>
        gtmTools.gtm_get_workspace_status(propertyAlias, workspaceId, credential)
      )
  );

  server.registerTool(
    'gtm_sync_workspace',
    {
      description:
        'Sincroniza el workspace con la versión base actual del contenedor. Puede dejar conflictos pendientes para resolver.',
      inputSchema: { propertyAlias: z.string(), workspaceId: z.string(), credential: credentialSchema },
    },
    ({ propertyAlias, workspaceId, credential }) =>
      safeRun('gtm_sync_workspace', () => gtmTools.gtm_sync_workspace(propertyAlias, workspaceId, credential))
  );

  server.registerTool(
    'gtm_resolve_conflict',
    {
      description:
        "Resuelve un conflicto de sincronización de una entidad puntual. favor='workspace' si el agente modificó esa entidad; favor='latest' si el cambio fue externo (ver ARCHITECTURE.md sección 9.2).",
      inputSchema: {
        propertyAlias: z.string(),
        workspaceId: z.string(),
        entityId: z.string(),
        favor: z.enum(['workspace', 'latest']),
        credential: credentialSchema,
      },
    },
    ({ propertyAlias, workspaceId, entityId, favor, credential }) =>
      safeRun('gtm_resolve_conflict', async () => {
        await gtmTools.gtm_resolve_conflict(propertyAlias, workspaceId, entityId, favor, credential);
        return { resolved: true };
      })
  );
}
