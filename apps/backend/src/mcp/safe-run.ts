/**
 * Envoltorio que convierte la ejecución de una herramienta MCP en un CallToolResult.
 */
import { AppError } from '../lib/errors.js';
import { childLogger } from '../lib/logger.js';

export const log = childLogger('mcp.server');

function toolResult(data: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(data) }] };
}

/**
 * Convierte una llamada a herramienta en un CallToolResult, sin dejar que
 * una excepción tire abajo la conexión MCP — el modelo de IA necesita ver
 * el error para poder reaccionar (reintentar con otros parámetros, avisar
 * al humano), no un cierre silencioso del server.
 */
export async function safeRun(name: string, fn: () => Promise<unknown>) {
  try {
    return toolResult(await fn());
  } catch (error) {
    const message = error instanceof AppError ? error.message : `Error inesperado ejecutando ${name}`;
    log.error({ err: error, tool: name }, 'fallo ejecutando herramienta MCP');
    return { content: [{ type: 'text' as const, text: message }], isError: true };
  }
}
