/**
 * Servidor MCP de herramientas de GTM.
 * Ver API.md para el contrato completo de cada herramienta que este
 * servidor debe exponer (gtm_* y browser_*).
 * Ver CLAUDE.md antes de implementar: no inventar firmas distintas
 * a las ya documentadas en API.md.
 */
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { registerProcessShutdown } from '../lib/graceful-shutdown.js';
import { log } from './safe-run.js';
import { registerGtmWorkspaceTools } from './register-gtm-workspace-tools.js';
import { registerGtmSetupTools } from './register-gtm-setup-tools.js';
import { registerGtmVersionTools } from './register-gtm-version-tools.js';
import { registerBrowserTools } from './register-browser-tools.js';
export { gtmParameterSchema, tagConfigSchema } from './schemas.js';

export const GTM_TOOL_NAMES = [
  'gtm_list_workspace_elements',
  'gtm_scan_existing_container',
  'gtm_get_or_create_active_workspace',
  'gtm_create_isolated_workspace',
  'gtm_find_entity_by_name',
  'gtm_create_trigger',
  'gtm_update_trigger',
  'gtm_enable_built_in_variables',
  'gtm_detect_tagging_style',
  'gtm_create_variable',
  'gtm_list_templates',
  'gtm_get_template',
  'gtm_ensure_template_installed',
  'gtm_get_platform_status',
  'gtm_create_tag',
  'gtm_update_tag',
  'gtm_delete_tag',
  'gtm_delete_trigger',
  'gtm_delete_variable',
  'gtm_pause_tag',
  'gtm_unpause_tag',
  'gtm_adopt_entity',
  'gtm_ensure_tracking_sdk_installed',
  'gtm_quick_preview_check',
  'gtm_bind_qa_environment',
  'gtm_validate_custom_html',
  'gtm_register_pending_item',
  'gtm_create_version',
  'gtm_delete_version',
  'gtm_cleanup_discarded_versions',
  'gtm_publish_version',
  'gtm_rollback_to_version',
  'gtm_export_catalog',
  'gtm_query_catalog',
  'gtm_get_workspace_status',
  'gtm_sync_workspace',
  'gtm_resolve_conflict',
] as const;

export const BROWSER_TOOL_NAMES = [
  'browser_run_qa_suite',
  'browser_preview_event_config',
  'browser_find_element',
  'browser_get_datalayer',
  'browser_get_network_calls',
  'browser_screenshot',
  'browser_request_manual_pick',
] as const;

export function createGtmMcpServer(): McpServer {
  const server = new McpServer({ name: 'gtm-mcp-server', version: '0.1.0' });

  registerGtmWorkspaceTools(server);
  registerGtmSetupTools(server);
  registerGtmVersionTools(server);
  registerBrowserTools(server);

  return server;
}

export async function startGtmMcpServer(): Promise<void> {
  const server = createGtmMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // Sin Fastify: alcanza con liberar Chromium (sesiones de QA vivas) y el
  // handle de SQLite al salir — ver src/lib/graceful-shutdown.ts.
  registerProcessShutdown();
  log.info('servidor MCP de GTM conectado (stdio)');
}

// Permite correr este archivo directamente (`npm run dev`, ver DEVELOPMENT.md)
// sin arrancar el servidor cuando otro módulo sólo importa createGtmMcpServer
// (por ejemplo, los tests).
const isMainModule = process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1];
if (isMainModule) {
  startGtmMcpServer().catch((error: unknown) => {
    log.error({ err: error }, 'no se pudo iniciar el servidor MCP');
    process.exitCode = 1;
  });
}
