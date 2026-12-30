/**
 * Preguntas que responde la persona en un diálogo del cliente (elicitation).
 * El modelo no puede responderlas ni saltarlas con un parámetro. No son una
 * prueba criptográfica: un hook de Claude Code puede responder por la persona.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { AppError } from '../lib/errors.js';

const WAIT_MS = 10 * 60_000;

export interface Question {
  message: string;
  /** Texto de la casilla que la persona marca. */
  confirm: string;
  /** Pide además una nota obligatoria. */
  note?: string;
}

const NOT_CONFIRMED = 'La persona no lo confirmó, así que no se hizo nada.';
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

export async function askPerson(
  server: McpServer,
  question: Question,
  signal?: AbortSignal
): Promise<{ note: string }> {
  if (!canAskForm(server)) throw new AppError('CONFIG_ERROR', CANNOT_ASK);
  const answer = await server.server.elicitInput(
    {
      message: question.message,
      requestedSchema: {
        type: 'object',
        properties: {
          confirmo: { type: 'boolean', title: question.confirm, default: false },
          ...(question.note
            ? { nota: { type: 'string' as const, title: question.note, minLength: 5, maxLength: 500 } }
            : {}),
        },
        required: ['confirmo', ...(question.note ? ['nota'] : [])],
      },
    },
    { signal, timeout: WAIT_MS }
  );
  if (answer.action !== 'accept' || answer.content?.confirmo !== true)
    throw new AppError('VALIDATION_ERROR', NOT_CONFIRMED);
  const note = typeof answer.content.nota === 'string' ? answer.content.nota.trim() : '';
  if (question.note && note.length < 5)
    throw new AppError('VALIDATION_ERROR', 'Falta la nota, así que no se hizo nada.');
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
  const answer = await server.server.elicitInput(
    { mode: 'url', message, url, elicitationId },
    { signal, timeout: WAIT_MS }
  );
  return answer.action === 'accept';
}
