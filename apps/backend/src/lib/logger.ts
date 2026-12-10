/**
 * Logging operacional (JSON estructurado vía pino). Ver LOGGING.md.
 * No confundir con las tablas de auditoría de negocio de DATABASE.md
 * (`publish_history`, `agent_managed_entities`) — esas persisten datos
 * de producto, esto son logs técnicos (requests, llamadas a APIs externas).
 *
 * Siempre escribe a stderr (fd 2), nunca a stdout: el servidor MCP
 * (`src/mcp/server.ts`) usa stdout exclusivamente para mensajes JSON-RPC
 * del protocolo stdio — cualquier log ahí lo corrompe para el cliente MCP
 * real (Claude Desktop, el AI SDK). Confirmado con una prueba manual de
 * proceso real (`npx tsx src/mcp/server.ts` + handshake JSON-RPC crudo).
 */
import pino from 'pino';

const isTest = process.env.VITEST === 'true' || process.env.NODE_ENV === 'test';
const isDev = process.env.NODE_ENV !== 'production' && !isTest;

export const logger = pino(
  {
    level: isTest ? 'silent' : (process.env.LOG_LEVEL ?? 'info'),
    transport: isDev
      ? { target: 'pino-pretty', options: { colorize: true, translateTime: 'HH:MM:ss', destination: 2 } }
      : undefined,
    // Nunca loguear API keys, credenciales de Service Account, ni tokens de
    // Environments (authorizationCode) — ver LOGGING.md.
    redact: {
      paths: ['apiKeyEncrypted', 'credentials', 'authorizationCode', '*.apiKeyEncrypted', '*.authorizationCode'],
      censor: '[redacted]',
    },
  },
  isDev ? undefined : pino.destination(2)
);

export function childLogger(scope: string) {
  return logger.child({ scope });
}
