/**
 * Preguntas que responde la persona en un diálogo del cliente (elicitation).
 * El modelo no puede responderlas ni saltarlas con un parámetro. No son una
 * prueba criptográfica: un hook de Claude Code puede responder por la persona.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  ErrorCode,
  McpError,
  type ElicitRequestFormParams,
  type ElicitRequestURLParams,
} from '@modelcontextprotocol/sdk/types.js';
import { AppError } from '../lib/errors.js';

const WAIT_MS = 10 * 60_000;

export interface Question {
  message: string;
  /** Casilla que hay que marcar. Solo al publicar o borrar: en lo demás, aceptar el diálogo ya es la respuesta. */
  confirm?: string;
  /** Pide una nota obligatoria. */
  note?: string;
}

const DECLINED = 'La persona no lo confirmó, así que no se hizo nada.';
const CLOSED =
  'La persona cerró la pregunta sin responder y no lo confirmó, así que no se hizo nada. Si quiere continuar, basta con pedirlo otra vez.';
const EXPIRED =
  'La pregunta venció a los 10 minutos sin respuesta, así que no se hizo nada. Si la persona quiere continuar, basta con pedirlo otra vez.';
const unticked = (confirm: string) =>
  `Llegó la respuesta sin marcar la casilla «${confirm}», así que no se hizo nada. Si la persona quiere continuar, hay que preguntar otra vez y marcarla.`;
const CANNOT_ASK =
  'Esto lo tiene que confirmar una persona y este cliente no puede preguntarle. Úsalo desde una sesión interactiva de Claude Code.';

type Elicitation = { form?: unknown; url?: unknown } | undefined;
const elicitation = (server: McpServer): Elicitation =>
  server.server.getClientCapabilities()?.elicitation as Elicitation;

/** Un cliente que declara `elicitation: {}` admite formularios. */
const canAskForm = (server: McpServer) => {
  const declared = elicitation(server);
  return declared !== undefined && (declared.form !== undefined || declared.url === undefined);
};
export const canOpenUrl = (server: McpServer) => elicitation(server)?.url !== undefined;

async function elicit(
  server: McpServer,
  params: ElicitRequestFormParams | ElicitRequestURLParams,
  signal?: AbortSignal
) {
  try {
    return await server.server.elicitInput(params, { signal, timeout: WAIT_MS });
  } catch (error) {
    if (error instanceof McpError && error.code === ErrorCode.RequestTimeout && !signal?.aborted)
      throw new AppError('VALIDATION_ERROR', EXPIRED);
    throw error;
  }
}

export async function askPerson(
  server: McpServer,
  question: Question,
  signal?: AbortSignal
): Promise<{ note: string }> {
  if (!canAskForm(server)) throw new AppError('CONFIG_ERROR', CANNOT_ASK);
  const answer = await elicit(
    server,
    {
      message: question.message,
      requestedSchema: {
        type: 'object',
        properties: {
          ...(question.confirm
            ? { confirmo: { type: 'boolean' as const, title: question.confirm, default: false } }
            : {}),
          ...(question.note
            ? { nota: { type: 'string' as const, title: question.note, minLength: 5, maxLength: 500 } }
            : {}),
        },
        required: [...(question.confirm ? ['confirmo'] : []), ...(question.note ? ['nota'] : [])],
      },
    },
    signal
  );
  if (answer.action !== 'accept')
    throw new AppError('VALIDATION_ERROR', answer.action === 'cancel' ? CLOSED : DECLINED);
  if (question.confirm && answer.content?.confirmo !== true)
    throw new AppError('VALIDATION_ERROR', unticked(question.confirm));
  const note = typeof answer.content?.nota === 'string' ? answer.content.nota.trim() : '';
  if (question.note && note.length < 5)
    throw new AppError(
      'VALIDATION_ERROR',
      'Falta la nota, así que no se hizo nada. Hay que preguntar otra vez y escribirla.'
    );
  return { note };
}

/** Pide abrir una dirección. `false` si la persona no quiso. */
export async function askToOpen(
  server: McpServer,
  message: string,
  url: string,
  elicitationId: string,
  signal?: AbortSignal
): Promise<boolean> {
  const answer = await elicit(server, { mode: 'url', message, url, elicitationId }, signal);
  return answer.action === 'accept';
}

interface OpenQuestion {
  signal: AbortSignal;
  result: Promise<void>;
}
const openQuestions = new WeakMap<McpServer, Map<string, OpenQuestion>>();

/**
 * Permisos que piden varias llamadas a la vez: se pregunta de a uno, y quien necesita lo mismo (`key`)
 * comparte la respuesta. `work` corre cuando no hay otra pregunta abierta: tiene que volver a mirar qué falta.
 */
export async function askInTurn(
  server: McpServer,
  key: string,
  signal: AbortSignal,
  work: () => Promise<void>
): Promise<void> {
  const open = openQuestions.get(server) ?? new Map<string, OpenQuestion>();
  openQuestions.set(server, open);
  for (;;) {
    const same = open.get(key);
    if (!same) break;
    try {
      return await same.result;
    } catch (error) {
      // Se canceló la otra llamada, no la respuesta de la persona: esta pregunta por su cuenta.
      if (!same.signal.aborted || signal.aborted) throw error;
    }
  }
  const before = [...open.values()].map((item) => item.result);
  const own: OpenQuestion = {
    signal,
    result: Promise.allSettled(before).then(async () => {
      signal.throwIfAborted();
      await work();
    }),
  };
  open.set(key, own);
  try {
    await own.result;
  } finally {
    if (open.get(key) === own) open.delete(key);
  }
}
