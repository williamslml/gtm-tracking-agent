/**
 * Registro técnico en JSON. Va siempre a stderr: stdout lleva solo el protocolo MCP y cualquier otro texto
 * lo rompería.
 */
import pino from 'pino';
import { redactSecrets } from './redact.js';

const isTest = process.env.VITEST === 'true';

const SECRET_KEYS = [
  'authorizationCode',
  'access_token',
  'refresh_token',
  'tokens',
  'codeVerifier',
  'code',
  'state',
  'credentials',
];

export const logger = pino(
  {
    level: isTest ? 'silent' : (process.env.GTM_AGENT_LOG_LEVEL ?? 'warn'),
    redact: { paths: [...SECRET_KEYS, ...SECRET_KEYS.map((key) => `*.${key}`)], censor: '[oculto]' },
    serializers: {
      err: (error: unknown) =>
        error instanceof Error
          ? {
              type: error.name,
              kind: (error as { code?: unknown }).code,
              message: redactSecrets(error.message),
              context: (error as { context?: unknown }).context,
              // Lo que respondió Google, que a la persona no se le muestra.
              detail: typeof error.cause === 'string' ? redactSecrets(error.cause) : undefined,
              stack: redactSecrets(error.stack ?? ''),
            }
          : redactSecrets(String(error)),
    },
  },
  pino.destination({ fd: 2, sync: true })
);

export function childLogger(scope: string) {
  return logger.child({ scope });
}
