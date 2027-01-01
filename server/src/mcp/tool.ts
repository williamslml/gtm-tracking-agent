/**
 * Registro de herramientas: permisos, confirmación de la primera escritura,
 * turno de la propiedad, progreso, cancelación y errores breves.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import es from 'zod/v4/locales/es.js';
import { assertNotedContainer, confirmWrites, getProperty, isWriteConfirmed } from '../gtm/client.js';
import { resolveWorkspaceId } from '../gtm/workspace-resolution.js';
import { containerLabel, dialogText } from '../lib/dialog.js';
import { sessions } from '../browser/sessions.js';
import { AppError } from '../lib/errors.js';
import { childLogger } from '../lib/logger.js';
import type { Operation } from '../lib/operation.js';
import { withPropertyLock } from '../lib/process-lock.js';
import { redactDeep, redactSecrets } from '../lib/redact.js';
import { connections } from '../stape/connection.js';
import { saveJsonEvidence } from '../store/evidence.js';
import { askInTurn, askPerson, type Question } from './ask.js';

export const log = childLogger('mcp.server');

/** Lo que se rechaza en la entrada de una herramienta también lo lee la persona. */
z.config(es());

/** `read` no cambia nada, `local` cambia datos del plugin, `write` y `delete` cambian el workspace de GTM. */
export type Access = 'read' | 'local' | 'write' | 'delete';

export interface FirstWrites {
  /** Cuenta y contenedor de cada propiedad, para mostrar en el diálogo. */
  text: string;
  /** Se llama cuando la persona ya aceptó. */
  save(): void;
}

export interface ToolContext {
  operation: Operation;
  signal: AbortSignal;
  /** Pregunta a la persona. Lanza si no acepta o si el cliente no puede preguntar. */
  ask(question: Question): Promise<{ note: string }>;
  /** Cuenta de Google de la persona: queda anotada en lo que confirma. */
  email(): Promise<string>;
  /** Pide confirmar cuenta y contenedor de las propiedades en las que todavía no se escribió, en un solo diálogo. */
  allowWrites(...propertyAliases: string[]): Promise<void>;
  /** Lo mismo, para sumarlo a un diálogo que se va a abrir igual. `null` si no falta confirmar nada. */
  firstWrites(...propertyAliases: string[]): Promise<FirstWrites | null>;
  server: McpServer;
}

export interface ToolSpec<S extends z.ZodRawShape> {
  title: string;
  description: string;
  input: S;
  access: Access;
  idempotent?: boolean;
  /** Reemplaza o borra datos aunque no sea un borrado en GTM. */
  destructive?: boolean;
  /** La operación toma por su cuenta los turnos que necesita. */
  ownLock?: boolean;
  /** La operación llama por su cuenta a `allowWrites` con todos sus contenedores. */
  ownConfirmation?: boolean;
  /** Sirve también para una propiedad que se quitó del plugin. */
  allowRemoved?: boolean;
  run(input: z.output<z.ZodObject<S>>, context: ToolContext): Promise<unknown>;
}

export interface RegisteredTool {
  name: string;
  access: Access;
  parameters: Array<{ name: string; optional: boolean }>;
}

const MAX_TEXT = 60_000;

/** El modelo la necesita para pedir la captura o el dataLayer; la de un sitio sí se oculta. */
const isBrowserSession = (value: unknown) => typeof value === 'string' && sessions.has(value);

/** El código de vista previa de un environment viaja en las direcciones: no se muestra. */
const hidePreviewCode = (text: string) =>
  text.replace(/(gtm_auth(?:=|%(?:25)*3D))(?:(?!%(?:25)*26)[^&"'\\\s])+/gi, '$1[oculto]');

function toText(name: string, data: unknown): string {
  const shown = data ?? { ok: true };
  // Lo que viene de un sitio puede traer credenciales en cualquier parte.
  const safe = hidePreviewCode(
    JSON.stringify(name.startsWith('browser_') ? redactDeep(shown, '', isBrowserSession) : shown)
  );
  if (safe.length <= MAX_TEXT) return safe;
  const file = saveJsonEvidence(`${name}_${randomUUID()}`, JSON.parse(safe));
  return JSON.stringify({
    tooLong: true,
    file,
    note: 'El resultado no cabe aquí y quedó completo en ese archivo. Este es el comienzo.',
    start: safe.slice(0, 4_000),
  });
}

function errorText(name: string, error: unknown, signal: AbortSignal): string {
  if (signal.aborted) return 'La operación se canceló.';
  if (error instanceof AppError) return redactSecrets(error.message);
  return `Ocurrió un error inesperado en ${name}. Vuelve a intentarlo; si se repite, pide un diagnóstico del plugin (gtm_diagnose).`;
}

const removedError = (alias: string) =>
  new AppError(
    'VALIDATION_ERROR',
    `"${alias}" se quitó del plugin. Regístrala de nuevo con /gtm-tracking:client-context.`
  );

export async function assertConnected(alias: string) {
  const property = await getProperty(alias);
  if (property.disconnected) throw removedError(alias);
  return property;
}

export function createRegistrar(server: McpServer) {
  const registered: RegisteredTool[] = [];

  function tool<S extends z.ZodRawShape>(name: string, spec: ToolSpec<S>): void {
    registered.push({
      name,
      access: spec.access,
      parameters: Object.entries(spec.input).map(([key, schema]) => ({
        name: key,
        optional: (schema as z.ZodTypeAny).isOptional(),
      })),
    });
    const writes = spec.access === 'write' || spec.access === 'delete';

    server.registerTool(
      name,
      {
        title: spec.title,
        description: spec.description,
        // Estricto: un parámetro inventado da un error que el modelo puede corregir, en vez de ignorarse.
        inputSchema: z.strictObject(spec.input),
        annotations: {
          title: spec.title,
          readOnlyHint: spec.access === 'read',
          destructiveHint: spec.destructive ?? spec.access === 'delete',
          idempotentHint: spec.idempotent ?? spec.access === 'read',
          openWorldHint: spec.access !== 'local',
        },
      },
      async (raw: Record<string, unknown>, extra) => {
        const { signal } = extra;
        const token = extra._meta?.progressToken;
        let last = -1;
        const context: ToolContext = {
          server,
          signal,
          operation: {
            signal,
            progress: (done, total, message) => {
              if (token === undefined || signal.aborted) return;
              last = Math.max(done, last + 0.001);
              void extra
                .sendNotification({
                  method: 'notifications/progress',
                  params: { progressToken: token, progress: last, total: Math.max(total, last), message },
                })
                .catch(() => undefined);
            },
          },
          ask: (question) => askPerson(server, question, signal),
          email: () => connections.requireGtmEmail(),
          firstWrites: async (...aliases) => {
            const properties: Array<Awaited<ReturnType<typeof assertConnected>>> = [];
            for (const alias of new Set(aliases)) properties.push(await assertConnected(alias));
            const email = await connections.requireGtmEmail();
            const pending = properties.filter((property) => !isWriteConfirmed(property, email));
            if (pending.length === 0) return null;
            for (const property of pending) await assertNotedContainer(property);
            const blocks = pending.map(
              (property) =>
                `Propiedad: ${dialogText(property.alias, 80)}\nContenedor: ${containerLabel(property)}\nCuenta de GTM: ${dialogText(property.accountId)}`
            );
            return {
              text:
                `Es el primer cambio que se hará en ${pending.length === 1 ? 'este contenedor' : `estos ${pending.length} contenedores`}.\n\n${blocks.join('\n\n')}` +
                `\nTu cuenta de Google: ${email}`,
              save: () => {
                for (const property of pending) confirmWrites(property, email);
              },
            };
          },
          allowWrites: async (...aliases) => {
            const needed = await context.firstWrites(...aliases);
            if (!needed) return;
            await askInTurn(server, `writes:${needed.text}`, signal, async () => {
              const pending = await context.firstWrites(...aliases);
              if (!pending) return;
              await context.ask({
                message: `¿Permitir que el plugin modifique el workspace?\n\n${pending.text}\n\nLos cambios quedan en el workspace. Nada se publica sin ti.`,
              });
              pending.save();
            });
          },
        };

        try {
          const input = raw as z.output<z.ZodObject<S>>;
          const alias = typeof raw.propertyAlias === 'string' ? raw.propertyAlias : null;
          if (alias && !spec.allowRemoved) await assertConnected(alias);
          if (writes && alias) {
            if (!spec.ownConfirmation) await context.allowWrites(alias);
            if (typeof raw.workspaceId === 'string') await resolveWorkspaceId(alias, raw.workspaceId);
          }
          const run = () => spec.run(input, context);
          const result =
            writes && alias && !spec.ownLock ? await withPropertyLock(alias, run, { signal }) : await run();
          return { content: [{ type: 'text' as const, text: toText(name, result) }] };
        } catch (error) {
          if (error instanceof AppError || signal.aborted)
            log.info({ err: error, tool: name }, 'la herramienta no pudo continuar');
          else log.error({ err: error, tool: name }, 'falló una herramienta');
          return { content: [{ type: 'text' as const, text: errorText(name, error, signal) }], isError: true };
        }
      }
    );
  }

  return { tool, registered };
}

export type Registrar = ReturnType<typeof createRegistrar>['tool'];

export const aliasParam = z.string().trim().min(1).max(80).describe('Nombre de la propiedad en el plugin.');
export const workspaceParam = z.string().regex(/^(0|[1-9]\d*)$/, 'Usa el número del workspace.');
export const idParam = z.string().trim().min(1).max(200);
export const pageParams = {
  offset: z.number().int().min(0).optional().describe('Desde qué fila (0 es la primera).'),
  limit: z.number().int().min(1).max(200).optional().describe('Cuántas filas (50 por defecto).'),
};

export function paginate<T>(rows: readonly T[], { offset = 0, limit = 50 }: { offset?: number; limit?: number }) {
  const items = rows.slice(offset, offset + limit);
  const next = offset + items.length;
  return { total: rows.length, items, nextOffset: next < rows.length ? next : null };
}
