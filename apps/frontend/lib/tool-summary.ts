/**
 * Traduce un `toolResult` crudo del AI SDK a una línea simple en español —
 * REQUIREMENTS.md "② Chat": "responde inline con lo que hizo... sin exponer
 * detalles técnicos internos (versiones de intento, mecánica de
 * Environments)". Nunca se muestra el `result`/`args` crudo en la interfaz.
 *
 * Ninguna etiqueta menciona vocabulario técnico de GTM (tag/trigger/
 * workspace/QA/dataLayer/Custom HTML/contenedor) — mismo criterio que
 * "Cómo hablarle al usuario" en CHAT_SYSTEM_PROMPT (apps/backend/src/ai/chat.ts):
 * la respuesta principal del chat ya no muestra nada de eso, así que este
 * rastro de acciones (texto chico debajo de esa misma respuesta) tampoco
 * puede, o la inconsistencia deja pasar jerga por otra puerta. Hallazgo real
 * (2026-09-15, pedido explícito: "busca patrones de textos prohibidos y
 * corrígelos").
 */
import type { ChatToolResult } from './types';

export const TOOL_LABELS: Record<string, string> = {
  gtm_list_workspace_elements: 'Revisó lo que ya existía',
  gtm_find_entity_by_name: 'Buscó si ya existía algo parecido',
  gtm_scan_existing_container: 'Revisó la configuración actual',
  gtm_get_or_create_active_workspace: 'Preparó todo para empezar',
  gtm_create_isolated_workspace: 'Preparó un espacio separado para este cambio',
  gtm_get_workspace_status: 'Revisó el estado del trabajo en curso',
  gtm_sync_workspace: 'Actualizó los cambios pendientes',
  gtm_resolve_conflict: 'Resolvió un conflicto de cambios',
  gtm_create_trigger: 'Configuró cuándo se activa el seguimiento',
  gtm_create_tag: 'Creó el seguimiento',
  gtm_update_tag: 'Actualizó el seguimiento',
  gtm_delete_tag: 'Eliminó el seguimiento',
  gtm_delete_trigger: 'Eliminó una condición de activación',
  gtm_delete_variable: 'Eliminó un dato guardado',
  gtm_register_pending_item: 'Lo dejó listo para validar',
  gtm_pause_tag: 'Pausó el seguimiento',
  gtm_unpause_tag: 'Reactivó el seguimiento',
  gtm_adopt_entity: 'Vinculó algo que ya existía',
  gtm_validate_custom_html: 'Validó el contenido del seguimiento',
  gtm_quick_preview_check: 'Verificó que todo esté bien armado',
  gtm_bind_qa_environment: 'Preparó el entorno de validación',
  gtm_create_version: 'Guardó una copia de los cambios',
  gtm_delete_version: 'Eliminó una copia guardada',
  gtm_cleanup_discarded_versions: 'Limpió copias que ya no servían',
  gtm_export_catalog: 'Exportó el catálogo de eventos',
  gtm_ensure_tracking_sdk_installed: 'Verificó la instalación del seguimiento',
  gtm_query_catalog: 'Consultó el catálogo de eventos',
  gtm_publish_version: 'Publicó los cambios',
  gtm_rollback_to_version: 'Volvió a una versión anterior',
  browser_run_qa_suite: 'Probó que todo funcione en el sitio real',
  browser_get_datalayer: 'Revisó el registro del evento',
  browser_get_network_calls: 'Revisó la actividad del sitio',
  browser_screenshot: 'Tomó una captura de pantalla',
  browser_find_element: 'Buscó el elemento en la página',
  browser_preview_event_config: 'Probó la configuración en la página real',
  browser_request_manual_pick: 'Pidió señalar el elemento manualmente',
};

/** Lo que está haciendo en este momento, para los pasos en curso. */
export const ACTIVE_TOOL_LABELS: Record<string, string> = {
  gtm_list_workspace_elements: 'Revisando lo que ya existe',
  gtm_find_entity_by_name: 'Buscando si ya existe algo parecido',
  gtm_scan_existing_container: 'Revisando la configuración actual',
  gtm_get_or_create_active_workspace: 'Preparando todo para empezar',
  gtm_ensure_tracking_sdk_installed: 'Verificando la instalación del seguimiento',
  gtm_query_catalog: 'Consultando el catálogo de eventos',
  gtm_create_trigger: 'Configurando cuándo se activa el seguimiento',
  gtm_create_tag: 'Creando el seguimiento',
  gtm_update_tag: 'Actualizando el seguimiento',
  gtm_quick_preview_check: 'Verificando que todo esté bien armado',
  gtm_register_pending_item: 'Dejándolo listo para validar',
  browser_find_element: 'Buscando el elemento en la página',
  browser_preview_event_config: 'Probando la configuración en la página real',
  browser_request_manual_pick: 'Preparando la selección en el sitio',
};

const NAME_KEYS = ['name', 'tagName', 'triggerName', 'entityName', 'eventName'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function firstStringField(source: unknown, keys: string[]): string | undefined {
  if (!isRecord(source)) return undefined;
  for (const key of keys) {
    const value = source[key];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return undefined;
}

/**
 * El protocolo MCP envuelve el valor de retorno real de cada tool como
 * `{ content: [{ type: 'text', text: '<json>' }] }` (ver `toolResult()` en
 * src/mcp/server.ts) — el AI SDK no lo desenvuelve, lo deja tal cual en
 * `toolResult.result`. Sin parsear ese `text`, nunca se encuentra el nombre
 * real de la entidad (name/tagName/etc.) y esta pantalla solo mostraba la
 * etiqueta genérica, nunca la entidad entre comillas.
 */
export function unwrapMcpToolResult(result: unknown): unknown {
  if (!isRecord(result) || !Array.isArray(result.content)) return result;
  const textPart = result.content.find(
    (part): part is { type: string; text: string } => isRecord(part) && part.type === 'text'
  );
  if (!textPart) return result;
  try {
    return JSON.parse(textPart.text);
  } catch {
    return result;
  }
}

function extractEntityName(args: unknown, result: unknown): string | undefined {
  return (
    firstStringField(unwrapMcpToolResult(result), NAME_KEYS) ??
    firstStringField(args, NAME_KEYS) ??
    firstStringField(isRecord(args) ? args.config : undefined, NAME_KEYS)
  );
}

/**
 * `safeRun()` en src/mcp/server.ts marca `isError: true` en el envoltorio
 * MCP cuando una tool call falla (ver su comentario: "el modelo necesita
 * ver el error para poder reaccionar"). Un intento fallido que el modelo
 * reintentó y corrigió solo es "ruido técnico interno" para el usuario
 * (REQUIREMENTS.md "② Chat": "Nunca se ve... reintentos internos"), así
 * que nunca se muestra como una acción — summarizeToolResult() no debe
 * llamarse para estos, ver el filtro en chat-panel.tsx.
 */
export function isFailedToolResult(toolResult: ChatToolResult): boolean {
  return isRecord(toolResult.result) && toolResult.result.isError === true;
}

/**
 * Bug real encontrado y confirmado (2026-09-15, verificado en vivo): una tool
 * sin entrada en TOOL_LABELS (browser_find_element, gtm_ensure_tracking_sdk_installed —
 * ambas ya agregadas arriba) caía en un fallback que mostraba el nombre
 * técnico crudo de la tool al usuario, ej. "Hizo una acción interna
 * (browser_find_element)" — justo lo que "Cómo hablarle al usuario"
 * (CHAT_SYSTEM_PROMPT) prohíbe. Nunca más el nombre crudo, aunque
 * TOOL_LABELS quede desactualizado en el futuro — defensa en profundidad,
 * la lista de arriba sigue siendo la fuente real para el label específico.
 */
const GENERIC_TOOL_LABEL = 'Hizo una acción interna';

export function summarizeToolResult(toolResult: ChatToolResult): string {
  const label = TOOL_LABELS[toolResult.toolName] ?? GENERIC_TOOL_LABEL;
  const entityName = extractEntityName(toolResult.args, toolResult.result);
  return entityName ? `${label}: "${entityName}"` : label;
}
