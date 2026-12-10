/**
 * Tarjeta de proceso del chat: el modelo declara qué proceso hizo, en qué
 * estado quedó y qué necesita de la persona. Es solo presentación: no es una
 * tool MCP, no toca Tag Manager ni la base. Los pasos de la tarjeta no salen de
 * aquí, sino de las herramientas que de verdad se ejecutaron.
 */
import { dynamicTool, type StopCondition, type ToolSet } from 'ai';
import { z } from 'zod';
import { detectSystemPromptLeak } from './guardrail.js';

export const PROCESS_REPORT_TOOL = 'chat_report_process';

export const processReportSchema = z.object({
  title: z.string().min(1).max(60).describe('Nombre corto del proceso, en lenguaje simple.'),
  summary: z.string().min(1).max(160).describe('Una frase sobre qué se hizo o por qué no se pudo.'),
  status: z
    .enum(['completed', 'in_review', 'pending', 'rejected'])
    .describe(
      'completed: quedó hecho. in_review: espera una decisión de la persona. pending: falta un dato o una acción suya. rejected: no se puede hacer como se pidió.'
    ),
  question: z
    .object({
      text: z.string().min(1).max(240),
      options: z.array(z.string().min(1).max(60)).min(2).max(4),
    })
    .optional()
    .describe('Una decisión con respuestas de un clic. Solo con status in_review o pending.'),
  request: z
    .object({
      text: z.string().min(1).max(240),
      items: z
        .array(z.object({ title: z.string().min(1).max(60), detail: z.string().min(1).max(200) }))
        .max(4)
        .optional(),
      field: z.enum(['url', 'text']).describe('url para una dirección; text para pegar un código u otro dato largo.'),
    })
    .optional()
    .describe('Datos que la persona tiene que enviar para continuar.'),
  details: z
    .array(z.object({ label: z.string().min(1).max(40), value: z.string().min(1).max(300) }))
    .max(8)
    .optional()
    .describe('Datos técnicos para quien quiera verlos: elemento, evento, datos capturados, página. Nunca credenciales.'),
});

/** El turno termina al entregar la tarjeta: no se gasta otra consulta del plan. */
export const processReported: StopCondition<ToolSet> = ({ steps }) =>
  steps.at(-1)?.toolResults.some(
    (result) => result.toolName === PROCESS_REPORT_TOOL && !(result.output as { isError?: boolean } | undefined)?.isError
  ) ?? false;

export function buildProcessReportTool() {
  return dynamicTool({
    description:
      'Muestra el resultado de tu turno como una tarjeta de proceso. Llámala una sola vez, al final, cuando hayas usado herramientas, bloqueado un pedido o necesites una decisión o un dato de la persona.',
    inputSchema: processReportSchema,
    // Con la misma forma que las tools MCP: la interfaz ignora un resultado con isError.
    execute: async (input) =>
      detectSystemPromptLeak(JSON.stringify(input))
        ? { isError: true, content: [{ type: 'text' as const, text: 'La tarjeta no se puede mostrar con ese contenido.' }] }
        : { ok: true },
  });
}
