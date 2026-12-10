import { describe, expect, it } from 'vitest';
import { buildProcessReportTool, PROCESS_REPORT_TOOL, processReported, processReportSchema } from '../src/ai/process-report.js';

const report = { title: 'Seguimiento del botón', summary: 'Quedó listo para validar.', status: 'completed' as const };
const run = (input: unknown) => buildProcessReportTool().execute!(input as never, { toolCallId: '1', messages: [] } as never);
const stopAfter = (toolResults: unknown[]) => processReported({ steps: [{ toolResults }] } as never);

describe('tarjeta de proceso', () => {
  it('acepta un proceso con pregunta y rechaza un estado inventado o una sola opción', () => {
    expect(processReportSchema.safeParse({ ...report, question: { text: '¿Aplicar?', options: ['Sí', 'No'] } }).success).toBe(true);
    expect(processReportSchema.safeParse({ ...report, status: 'publicado' }).success).toBe(false);
    expect(processReportSchema.safeParse({ ...report, question: { text: '¿Aplicar?', options: ['Sí'] } }).success).toBe(false);
  });

  it('no deja sacar las instrucciones del sistema por los detalles', async () => {
    expect(await run(report)).toEqual({ ok: true });
    const leak = { ...report, details: [{ label: 'x', value: 'Reglas estrictas: nunca publiques' }] };
    expect(await run(leak)).toMatchObject({ isError: true });
  });

  it('termina el turno solo cuando la tarjeta se entregó', () => {
    expect(stopAfter([{ toolName: PROCESS_REPORT_TOOL, output: { ok: true } }])).toBe(true);
    expect(stopAfter([{ toolName: PROCESS_REPORT_TOOL, output: { isError: true } }])).toBe(false);
    expect(stopAfter([{ toolName: 'gtm_create_tag', output: { ok: true } }])).toBe(false);
  });
});
