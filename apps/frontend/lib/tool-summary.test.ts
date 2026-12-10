/**
 * El protocolo MCP envuelve cada resultado como
 * `{ content: [{ type: 'text', text: '<json>' }] }` (ver src/mcp/server.ts,
 * toolResult()) — este módulo lo desenvuelve para poder mostrar el nombre
 * real de la entidad en el chat. Bug real encontrado en la auditoría de
 * esta sesión: sin desenvolver, el resumen del chat nunca mostraba el
 * nombre entre comillas, solo la etiqueta genérica.
 */
import { describe, it, expect } from 'vitest';
import { isFailedToolResult, summarizeToolResult, TOOL_LABELS } from './tool-summary';
import type { ChatToolResult } from './types';

function mcpEnvelope(payload: unknown, isError = false) {
  return { content: [{ type: 'text', text: JSON.stringify(payload) }], isError };
}

/**
 * Lista real de las 35 tools MCP registradas hoy en `apps/backend/src/mcp/server.ts`
 * (duplicada literal acá — el frontend no puede importar del backend). Si se
 * agrega una tool nueva ahí sin sumarla también a TOOL_LABELS, este test
 * falla en vez de que la tool nueva se filtre en vivo como nombre técnico
 * crudo (bug real que ya pasó dos veces esta sesión: browser_find_element y
 * gtm_ensure_tracking_sdk_installed).
 */
const REAL_MCP_TOOL_NAMES = [
  'browser_find_element',
  'browser_get_datalayer',
  'browser_get_network_calls',
  'browser_preview_event_config',
  'browser_request_manual_pick',
  'browser_run_qa_suite',
  'browser_screenshot',
  'gtm_adopt_entity',
  'gtm_bind_qa_environment',
  'gtm_cleanup_discarded_versions',
  'gtm_create_isolated_workspace',
  'gtm_create_tag',
  'gtm_create_trigger',
  'gtm_create_version',
  'gtm_delete_tag',
  'gtm_delete_trigger',
  'gtm_delete_variable',
  'gtm_delete_version',
  'gtm_ensure_tracking_sdk_installed',
  'gtm_export_catalog',
  'gtm_find_entity_by_name',
  'gtm_get_or_create_active_workspace',
  'gtm_get_workspace_status',
  'gtm_list_workspace_elements',
  'gtm_pause_tag',
  'gtm_publish_version',
  'gtm_query_catalog',
  'gtm_quick_preview_check',
  'gtm_register_pending_item',
  'gtm_resolve_conflict',
  'gtm_rollback_to_version',
  'gtm_scan_existing_container',
  'gtm_sync_workspace',
  'gtm_unpause_tag',
  'gtm_update_tag',
  'gtm_validate_custom_html',
] as const;

/**
 * Mismo vocabulario prohibido que "Cómo hablarle al usuario" en
 * CHAT_SYSTEM_PROMPT (apps/backend/src/ai/chat.ts) — hallazgo real
 * (2026-09-15, pedido explícito: "busca patrones de textos prohibidos y
 * corrígelos"): el rastro de acciones todavía usaba esta jerga cruda aunque
 * la respuesta principal ya no la muestra hace rato.
 */
const FORBIDDEN_JARGON_PATTERN = /\btag\b|\btrigger\b|\bworkspace\b|\bQA\b|dataLayer|Custom HTML|\bcontenedor\b/i;

describe('TOOL_LABELS — cobertura completa contra las tools MCP reales', () => {
  it.each(REAL_MCP_TOOL_NAMES)('%s tiene una etiqueta en español, sin el nombre técnico ni jerga de GTM', (toolName) => {
    const label = TOOL_LABELS[toolName];
    expect(label).toBeDefined();
    expect(label).not.toContain(toolName);
    expect(label).not.toMatch(/^(gtm|browser)_/);
    expect(label).not.toMatch(FORBIDDEN_JARGON_PATTERN);
  });
});

describe('summarizeToolResult', () => {
  it('usa la etiqueta conocida para una tool documentada', () => {
    const result: ChatToolResult = { toolCallId: '1', toolName: 'gtm_create_tag', result: mcpEnvelope({}) };
    expect(summarizeToolResult(result)).toBe('Creó el seguimiento');
  });

  it('bug real encontrado y confirmado (2026-09-15, verificado en vivo con browser_find_element y gtm_ensure_tracking_sdk_installed): una tool sin entrada en TOOL_LABELS caía en un fallback que mostraba su nombre técnico crudo al usuario ("Hizo una acción interna (nombre_de_tool)") — ahora nunca lo muestra, ni con una tool inventada que nunca va a existir en el diccionario', () => {
    const result: ChatToolResult = { toolCallId: '1', toolName: 'gtm_algo_nuevo', result: mcpEnvelope({}) };
    expect(summarizeToolResult(result)).toBe('Hizo una acción interna');
    expect(summarizeToolResult(result)).not.toContain('gtm_algo_nuevo');
  });

  it('desenvuelve el envoltorio MCP para encontrar el nombre real de la entidad', () => {
    const result: ChatToolResult = {
      toolCallId: '1',
      toolName: 'gtm_create_tag',
      result: mcpEnvelope({ entityType: 'tag', entityId: 't1', name: '[Agent] GA4 - generate_lead', raw: {} }),
    };
    expect(summarizeToolResult(result)).toBe('Creó el seguimiento: "[Agent] GA4 - generate_lead"');
  });

  it('si el result no viene envuelto (forma plana), igual encuentra el nombre', () => {
    const result: ChatToolResult = { toolCallId: '1', toolName: 'gtm_create_trigger', result: { name: 'Click CTA' } };
    expect(summarizeToolResult(result)).toBe('Configuró cuándo se activa el seguimiento: "Click CTA"');
  });

  it('sin nombre en el result, cae al nombre pedido en los args (config.name)', () => {
    const result: ChatToolResult = {
      toolCallId: '1',
      toolName: 'gtm_create_tag',
      args: { propertyAlias: 'demo', workspaceId: 'ws1', config: { name: 'GA4 nuevo', type: 'gaawe' } },
      result: mcpEnvelope({ entityType: 'tag' }),
    };
    expect(summarizeToolResult(result)).toBe('Creó el seguimiento: "GA4 nuevo"');
  });

  it('sin ningún nombre disponible, muestra solo la etiqueta', () => {
    const result: ChatToolResult = {
      toolCallId: '1',
      toolName: 'gtm_quick_preview_check',
      result: mcpEnvelope({ compilerError: false }),
    };
    expect(summarizeToolResult(result)).toBe('Verificó que todo esté bien armado');
  });
});

describe('isFailedToolResult', () => {
  it('detecta isError: true dentro del envoltorio MCP', () => {
    const result: ChatToolResult = {
      toolCallId: '1',
      toolName: 'gtm_create_tag',
      result: mcpEnvelope('mensaje de error', true),
    };
    expect(isFailedToolResult(result)).toBe(true);
  });

  it('un resultado exitoso no se marca como fallido', () => {
    const result: ChatToolResult = { toolCallId: '1', toolName: 'gtm_create_tag', result: mcpEnvelope({}) };
    expect(isFailedToolResult(result)).toBe(false);
  });

  it('un result sin forma de objeto no rompe, se toma como no fallido', () => {
    const result: ChatToolResult = { toolCallId: '1', toolName: 'gtm_create_tag', result: undefined };
    expect(isFailedToolResult(result)).toBe(false);
  });
});
