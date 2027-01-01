/**
 * Único punto de salida hacia Stape. Toda llamada pasa por la lista permitida
 * antes de salir; el transporte no se exporta para que nadie pueda saltarla.
 */
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { AppError, type AppErrorCode } from '../lib/errors.js';
import { childLogger } from '../lib/logger.js';
import { isConnected } from './account.js';
import { NO_REDIRECT, StoredOAuthProvider } from './oauth-provider.js';
import { assertAllowed, type StapePath } from './policy.js';
import { ensureFresh } from './refresh.js';
import {
  backoffDelay,
  DEFAULT_RETRY_POLICY,
  isReadOnly,
  isRetrySafe,
  parseRetryAfter,
  QuotaError,
  quotaGiveUpError,
  type RetryPolicy,
} from './retry.js';
import { createScheduler, type Scheduler } from './scheduler.js';
import { stapeServerUrl, type StapeServer } from './servers.js';
import { readRecord, updateRecord } from './store.js';

const log = childLogger('stape');

export interface ToolResult {
  isError?: boolean;
  content?: Array<{ type: string; text?: string }>;
}

export type Transport = (server: StapeServer, tool: string, args: Record<string, unknown>) => Promise<ToolResult>;

export type StapeCall = (
  path: StapePath,
  server: StapeServer,
  tool: string,
  args?: Record<string, unknown>
) => Promise<unknown>;

export function reconnectError(server: StapeServer): AppError {
  return new AppError(
    server === 'gtm' ? 'GTM_PERMISSION_DENIED' : 'GA4_PERMISSION_DENIED',
    `La conexión con ${server === 'gtm' ? 'Tag Manager' : 'Analytics'} venció o no existe. Conecta tu cuenta de Google con /gtm-tracking:setup.`
  );
}

const isHttpQuota = (error: unknown): error is StreamableHTTPError =>
  error instanceof StreamableHTTPError && error.code === 429;

const sendToStape: Transport = async (server, tool, args) => {
  // Un fallo al renovar por adelantado no corta la consulta: el cliente lo reintenta.
  await ensureFresh(server).catch(() => undefined);
  const credentials = (await readRecord())[server];
  if (!isConnected(credentials)) throw reconnectError(server);

  const provider = new StoredOAuthProvider(server, NO_REDIRECT);
  const client = new Client({ name: 'gtm-tracking-agent', version: '1.0.0' });
  let isSent = false;
  try {
    await client.connect(new StreamableHTTPClientTransport(stapeServerUrl(server), { authProvider: provider }));
    isSent = true;
    return (await client.callTool({ name: tool, arguments: args })) as ToolResult;
  } catch (error) {
    // El SDK pide autorizar de nuevo cuando ni renovando consigue acceso.
    // Si el acceso cambió mientras tanto, otro lo renovó: la conexión sigue viva.
    const stored = (await readRecord())[server]?.tokens;
    const renewedElsewhere = stored !== undefined && stored.access_token !== credentials!.tokens!.access_token;
    if ((error instanceof UnauthorizedError || provider.authorizationUrl) && !renewedElsewhere) {
      // El SDK borra la llave de renovación cuando se la rechazan. Si sigue ahí, renovar falló por otra causa.
      if (stored?.refresh_token) {
        throw new AppError(
          'EXTERNAL_SERVICE_ERROR',
          'No se pudo renovar la conexión con Google mediante Stape, así que no se hizo nada. Inténtalo en unos minutos; si sigue igual, conecta otra vez con /gtm-tracking:setup.',
          { retryable: true, cause: error }
        );
      }
      await updateRecord((record) => {
        record[server] = { ...record[server], needsReconnect: true };
      });
      throw reconnectError(server);
    }
    if (!isSent && !(error instanceof AppError) && !isHttpQuota(error)) {
      throw new AppError(
        'EXTERNAL_SERVICE_ERROR',
        'No se pudo conectar con Google mediante Stape, así que no se hizo nada. Revisa tu conexión a internet e inténtalo nuevamente.',
        { retryable: true, cause: error }
      );
    }
    throw error;
  } finally {
    await client.close().catch(() => undefined);
  }
};

/** El número puede ser parte de un nombre o de un ID: solo cuenta como estado al comienzo o después de decirlo. */
const hasStatus = (text: string, status: string) =>
  new RegExp(`(?:^\\W*|\\b(?:status|code|http|error)\\b[^\\d\\n]{0,20})${status}\\b`, 'i').test(text);
const QUOTA = /\bquota\b|rate[ -]?limit|too many requests|RESOURCE_EXHAUSTED/i;

const quotaError = (server: StapeServer, text: string) =>
  new QuotaError(
    server === 'gtm' ? 'GTM_QUOTA_EXCEEDED' : 'GA4_QUOTA_EXCEEDED',
    'Se alcanzó el límite de consultas. Espera un momento e inténtalo nuevamente.',
    text.slice(0, 500),
    parseRetryAfter(text)
  );

function toolError(server: StapeServer, text: string): AppError {
  const prefix = server === 'gtm' ? 'GTM' : 'GA4';
  // Los nombres vienen entre comillas: un tag «quota» que no existe no es un límite.
  if (hasStatus(text, '429') || QUOTA.test(text.replace(/(['"`])[^'"`\n]{1,200}\1/g, '')))
    return quotaError(server, text);
  const [suffix, message] =
    server === 'gtm' && (hasStatus(text, '409') || /conflict|fingerprint/i.test(text))
      ? (['CONFLICT', 'Alguien cambió este elemento en GTM. Vuelve a leerlo e inténtalo nuevamente.'] as const)
      : hasStatus(text, '40[13]') || /permission|forbidden|unauthori[sz]ed|insufficient/i.test(text)
        ? (['PERMISSION_DENIED', 'Tu cuenta de Google no tiene permiso para esta operación.'] as const)
        : hasStatus(text, '404') || /not found/i.test(text)
          ? (['NOT_FOUND', 'No se encontró el elemento en Google.'] as const)
          : (['API_ERROR', 'Google no pudo completar la operación. Inténtalo nuevamente.'] as const);
  return new AppError(`${prefix}_${suffix}` as AppErrorCode, message, { retryable: false, cause: text.slice(0, 500) });
}

/** Stape puede cambiar el nombre de sus herramientas sin aviso. */
const isMissingTool = (error: unknown) =>
  error instanceof McpError && error.code === ErrorCode.InvalidParams && /tool .* not found/i.test(error.message);

/** Stape contestó que no: el cambio no llegó a hacerse. */
const wasRejected = (error: unknown): error is Error =>
  (error instanceof McpError &&
    [ErrorCode.InvalidParams, ErrorCode.InvalidRequest, ErrorCode.MethodNotFound].includes(error.code)) ||
  (error instanceof StreamableHTTPError && (error.code ?? 0) >= 400 && (error.code ?? 0) < 500);

/** Un cambio se envió y nada dice si se hizo. */
export class UnansweredError extends AppError {}

/** Google falló mientras trabajaba: el cambio pudo quedar hecho. */
const failedMidway = (text: string) =>
  hasStatus(text, '50[0234]') || /deadline exceeded|currently unavailable|backend ?error|internal error/i.test(text);

/** La respuesta se perdió. Repetir una creación a ciegas la duplicaría. */
function noResponse(server: StapeServer, args: Record<string, unknown>, error: unknown): AppError {
  const code = server === 'gtm' ? 'GTM_API_ERROR' : 'GA4_API_ERROR';
  return isRetrySafe(server, args)
    ? new AppError(code, 'Google no respondió a tiempo. Inténtalo nuevamente en un momento.', {
        retryable: true,
        cause: error,
      })
    : new UnansweredError(
        code,
        'Google no lo confirmó y no se sabe si el cambio quedó hecho. Revisa cómo está en Tag Manager antes de repetirlo.',
        { cause: error }
      );
}

function parse(server: StapeServer, args: Record<string, unknown>, result: ToolResult): unknown {
  const text = (result.content ?? [])
    .filter((part) => part.type === 'text')
    .map((part) => part.text ?? '')
    .join('');
  if (result.isError) {
    const error = toolError(server, text);
    const isUnclear = error.code === 'GTM_API_ERROR' && !isRetrySafe(server, args) && failedMidway(text);
    throw isUnclear ? noResponse(server, args, new Error(text.slice(0, 500))) : error;
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new AppError(
      server === 'gtm' ? 'GTM_API_ERROR' : 'GA4_API_ERROR',
      'Stape devolvió una respuesta que no se pudo leer.'
    );
  }
}

export interface GatewayOptions {
  /** Concurrencia y cuota compartidas por las llamadas de este gateway. */
  scheduler?: Scheduler;
  retry?: RetryPolicy;
  /** Pausa entre intentos; las pruebas la sustituyen. */
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Cada llamada: lista permitida, cola con concurrencia acotada y, ante un error de
 * cuota, espera y reintento solo si repetirla es seguro (`isRetrySafe`). Un error de
 * cuota también baja la concurrencia a 1 para todas las llamadas en curso.
 * Las lecturas idénticas simultáneas comparten una sola llamada (nunca se guarda el
 * resultado: al terminar, la siguiente vuelve a leer).
 */
export function createGateway(transport: Transport = sendToStape, options: GatewayOptions = {}): StapeCall {
  const scheduler = options.scheduler ?? createScheduler();
  const policy = options.retry ?? DEFAULT_RETRY_POLICY;
  const sleep = options.sleep ?? wait;
  const random = options.random ?? Math.random;
  const reads = new Map<string, Promise<unknown>>();

  async function attempt(
    path: StapePath,
    server: StapeServer,
    tool: string,
    args: Record<string, unknown>
  ): Promise<unknown> {
    const retryable = isRetrySafe(server, args);
    let waited = 0;
    for (let tries = 1; ; tries++) {
      try {
        return await scheduler.run(async () => {
          const result = await transport(server, tool, args).catch((error: unknown) => {
            if (!isHttpQuota(error)) throw error;
            scheduler.reportQuota();
            // El límite puede venir solo en el estado de la respuesta, sin un texto que lo diga.
            throw quotaError(server, error.message);
          });
          log.info({ path, server, tool, action: args.action, ok: !result.isError }, 'Llamada a Stape');
          try {
            return parse(server, args, result);
          } catch (error) {
            // Se avisa antes de soltar el lugar: así la siguiente llamada en cola ya ve el límite bajo.
            if (error instanceof QuotaError) scheduler.reportQuota();
            throw error;
          }
        });
      } catch (error) {
        if (isMissingTool(error)) {
          throw new AppError(
            server === 'gtm' ? 'GTM_API_ERROR' : 'GA4_API_ERROR',
            `Stape ya no ofrece la herramienta "${tool}". Actualiza el plugin; si ya tienes la última versión, avisa a quien lo mantiene.`
          );
        }
        if (!(error instanceof AppError)) {
          throw wasRejected(error) ? toolError(server, error.message) : noResponse(server, args, error);
        }
        if (!(error instanceof QuotaError)) throw error;
        if (!retryable) throw quotaGiveUpError(server, error, false);
        const delay = backoffDelay(tries, error.retryAfterMs, policy, random);
        if (tries >= policy.maxAttempts || waited + delay > policy.maxTotalWaitMs) {
          log.warn(
            { path, server, tool, action: args.action, tries, waited },
            'Cuota de Google: se agotaron los reintentos'
          );
          throw quotaGiveUpError(server, error, true);
        }
        log.warn(
          { path, server, tool, action: args.action, tries, delay },
          'Cuota de Google: se espera y se reintenta'
        );
        waited += delay;
        await sleep(delay);
      }
    }
  }

  return async (path, server, tool, args = {}) => {
    assertAllowed(path, server, tool, args);
    if (!isReadOnly(args)) {
      // Una lectura que empezó antes del cambio no sirve a quien pregunta durante el cambio ni después.
      reads.clear();
      return attempt(path, server, tool, args).finally(() => reads.clear());
    }
    const key = JSON.stringify([path, server, tool, args]);
    let shared = reads.get(key);
    if (!shared) {
      const own = attempt(path, server, tool, args).finally(() => {
        if (reads.get(key) === own) reads.delete(key);
      });
      shared = own;
      reads.set(key, own);
    }
    // Copia: quien la recibe puede modificarla sin afectar a los demás.
    return structuredClone(await shared);
  };
}

export const callStape: StapeCall = createGateway();
