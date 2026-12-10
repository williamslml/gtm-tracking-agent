/**
 * Detecta el resultado de la tool `browser_request_manual_pick` (selección
 * visual asistida, ver ARCHITECTURE.md junto a QA manual) entre las `parts`
 * de un mensaje de `useChat`, para que `chat-panel.tsx` lo muestre como un
 * botón "Abrir selector en el sitio" en vez de la línea de resumen genérica
 * de `tool-summary.ts`. Función pura, separada para poder testearla sin
 * renderizar el componente.
 *
 * Todas las tools de este proyecto llegan al AI SDK como "dynamic" —
 * `mcpClient.tools()` (ai/chat.ts) se llama sin argumentos, y `@ai-sdk/mcp`
 * arma cada tool vía `dynamicTool()` por default (`schemas: 'automatic'`,
 * confirmado en su código fuente) — así que siempre aparecen como
 * `type: 'dynamic-tool'` en las parts del mensaje, nunca como el `ToolUIPart`
 * estático (que exige que el nombre de la tool sea conocido en tiempo de
 * compilación, no es este caso).
 */
import { isFailedToolResult, unwrapMcpToolResult } from './tool-summary';
import type { ChatToolResult } from './types';

export interface ManualPickRequest {
  pickId: string;
  link: string;
}

export interface DynamicToolPart {
  type: 'dynamic-tool';
  toolCallId: string;
  toolName: string;
  state: string;
  input?: unknown;
  output?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function isDynamicToolPart(part: unknown): part is DynamicToolPart {
  return isRecord(part) && part.type === 'dynamic-tool' && typeof part.toolName === 'string';
}

/** Convierte una part de tool dinámica ya resuelta al shape que ya entienden `isFailedToolResult`/`summarizeToolResult` — evita reescribir esa lógica ya probada. */
export function dynamicToolPartToChatToolResult(part: DynamicToolPart): ChatToolResult {
  return { toolCallId: part.toolCallId, toolName: part.toolName, args: part.input, result: part.output };
}

/** Parts de tool dinámica con `state: 'output-available'` (resueltas) de un mensaje — helper compartido por chat-panel.tsx para armar las líneas de resumen. */
export function resolvedDynamicToolResults(parts: unknown[]): ChatToolResult[] {
  return parts
    .filter(isDynamicToolPart)
    .filter((part) => part.state === 'output-available')
    .map(dynamicToolPartToChatToolResult);
}

export function extractManualPickRequest(parts: unknown[]): ManualPickRequest | null {
  for (const toolResult of resolvedDynamicToolResults(parts)) {
    if (toolResult.toolName !== 'browser_request_manual_pick' || isFailedToolResult(toolResult)) continue;
    const unwrapped = unwrapMcpToolResult(toolResult.result);
    if (isRecord(unwrapped) && typeof unwrapped.pickId === 'string' && typeof unwrapped.link === 'string') {
      return { pickId: unwrapped.pickId, link: unwrapped.link };
    }
  }
  return null;
}
