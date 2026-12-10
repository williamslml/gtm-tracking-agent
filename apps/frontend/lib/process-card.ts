/**
 * Convierte un mensaje del asistente en su tarjeta de proceso. Lo que se hizo
 * (los pasos) sale de las herramientas que de verdad se ejecutaron; el título,
 * lo que se pide y los detalles, de la tarjeta que declara el modelo
 * (`chat_report_process`). Función pura.
 */
import type { PendingItemQaStatus } from './types';
import { dynamicToolPartToChatToolResult, isDynamicToolPart, type DynamicToolPart } from './manual-pick-tool-result';
import { ACTIVE_TOOL_LABELS, isFailedToolResult, summarizeToolResult } from './tool-summary';

export const PROCESS_REPORT_TOOL = 'chat_report_process';

export type ProcessStatus = 'running' | 'completed' | 'in_review' | 'pending' | 'rejected';

export interface ProcessStep {
  id: string;
  label: string;
  done: boolean;
  at?: number;
}

export type StageStatus = 'done' | 'running' | 'problem' | 'pending' | 'skipped';

export interface ProcessStage {
  id: string;
  label: string;
  status: StageStatus;
  /** Acciones de este turno dentro de la etapa. */
  steps: ProcessStep[];
  /** Dónde ocurre lo que no pasa en el chat. */
  note?: string;
}

/** Las etapas de un seguimiento, siempre las mismas y en este orden. */
const STAGES: ReadonlyArray<{ id: string; label: string; tools: readonly string[]; note?: string }> = [
  {
    id: 'prepare',
    label: 'Preparación',
    tools: ['gtm_get_or_create_active_workspace', 'gtm_create_isolated_workspace', 'gtm_ensure_tracking_sdk_installed', 'gtm_sync_workspace', 'gtm_bind_qa_environment'],
  },
  { id: 'page', label: 'Revisión de la página', tools: ['browser_find_element', 'browser_request_manual_pick', 'browser_screenshot', 'browser_get_datalayer', 'browser_get_network_calls'] },
  {
    id: 'existing',
    label: 'Revisión de lo existente',
    tools: ['gtm_list_workspace_elements', 'gtm_find_entity_by_name', 'gtm_scan_existing_container', 'gtm_query_catalog', 'gtm_export_catalog', 'gtm_get_workspace_status'],
  },
  {
    id: 'setup',
    label: 'Configuración del seguimiento',
    tools: ['gtm_create_trigger', 'gtm_create_tag', 'gtm_update_tag', 'gtm_pause_tag', 'gtm_unpause_tag', 'gtm_adopt_entity', 'gtm_delete_tag', 'gtm_delete_trigger', 'gtm_delete_variable', 'gtm_resolve_conflict', 'gtm_validate_custom_html'],
  },
  { id: 'check', label: 'Prueba en la página', tools: ['browser_preview_event_config', 'gtm_quick_preview_check', 'browser_run_qa_suite', 'gtm_create_version'] },
  { id: 'register', label: 'Registro para validar', tools: ['gtm_register_pending_item'] },
  { id: 'platform', label: 'Envío a plataformas', tools: [] },
  { id: 'qa', label: 'Validación', tools: [] },
  { id: 'publish', label: 'Aprobación y publicación', tools: [], note: 'La hace una persona' },
];

export interface PlatformChoice {
  alias: string;
  platform: string;
}

export interface PendingState {
  id: string;
  entityId: string;
  qaStatus: PendingItemQaStatus;
  rejectedAt?: string | null;
}

export interface ProcessCard {
  status: ProcessStatus;
  title: string;
  summary: string;
  steps: ProcessStep[];
  /** El flujo completo con el estado de cada etapa, contando los turnos anteriores. */
  stages: ProcessStage[];
  question?: { text: string; options: string[] };
  request?: { text: string; items: Array<{ title: string; detail: string }>; field: 'url' | 'text' };
  details: Array<{ label: string; value: string }>;
  /** El seguimiento quedó registrado: el paso siguiente es validarlo. */
  readyToValidate: boolean;
  /** Plataformas registradas que todavía se pueden elegir para este seguimiento. */
  platformChoices: PlatformChoice[];
  /** Elemento registrado que aún no pasó la validación. */
  validateItemId?: string;
}

const STATUSES = ['completed', 'in_review', 'pending', 'rejected'] as const;
const REGISTERED_TOOL = 'gtm_register_pending_item';
const PICK_TOOL = 'browser_request_manual_pick';

type Row = Record<string, unknown>;

const record = (value: unknown): Row | null => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Row) : null);
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** La entrada de la tarjeta llega del modelo: se lee campo por campo. */
function readReport(input: unknown) {
  const data = record(input);
  if (!data || !text(data.title)) return null;

  const question = record(data.question);
  const options = list(question?.options).map(text).filter(Boolean).slice(0, 4);
  const request = record(data.request);

  return {
    title: text(data.title),
    summary: text(data.summary),
    status: STATUSES.find((status) => status === data.status),
    question: question && text(question.text) && options.length >= 2 ? { text: text(question.text), options } : undefined,
    request:
      request && text(request.text)
        ? {
            text: text(request.text),
            items: list(request.items).flatMap((item) => {
              const row = record(item);
              return row && text(row.title) ? [{ title: text(row.title), detail: text(row.detail) }] : [];
            }),
            field: request.field === 'url' ? ('url' as const) : ('text' as const),
          }
        : undefined,
    details: list(data.details).flatMap((item) => {
      const row = record(item);
      return row && text(row.label) && text(row.value) ? [{ label: text(row.label), value: text(row.value) }] : [];
    }),
  };
}

const finished = (part: DynamicToolPart) => part.state === 'output-available';
const ended = (part: DynamicToolPart) => finished(part) || part.state === 'output-error';
const succeeded = (part: DynamicToolPart) => finished(part) && !isFailedToolResult(dynamicToolPartToChatToolResult(part));

function buildStages(all: DynamicToolPart[], current: ProcessStep[], currentTools: Map<string, string>, streaming: boolean): ProcessStage[] {
  const stages = STAGES.map(({ id, label, tools, note }): ProcessStage => {
    const used = all.filter((part) => tools.includes(part.toolName));
    const running = streaming && used.some((part) => !ended(part));
    const last = [...used].reverse().find(ended);
    const status: StageStatus = running ? 'running' : used.some(succeeded) ? 'done' : last ? 'problem' : 'pending';
    return { id, label, note, status, steps: current.filter((step) => tools.includes(currentTools.get(step.id) ?? '')) };
  });
  // Una etapa sin acciones que ya quedó atrás no fue necesaria.
  const reached = stages.reduce((index, stage, position) => (stage.status === 'pending' ? index : position), -1);
  return stages.map((stage, position) => (stage.status === 'pending' && position < reached ? { ...stage, status: 'skipped' } : stage));
}

const registeredEntity = (work: DynamicToolPart[]) =>
  record(record(work.find((part) => part.toolName === REGISTERED_TOOL && succeeded(part))?.input)?.entity)?.entityId;

/** `null` cuando el turno fue solo conversación: se muestra como un mensaje normal. */
export function buildProcessCard(
  parts: unknown[],
  {
    streaming = false,
    awaitingPick = false,
    stepTimes = {},
    previousParts = [],
    pendingItems = [],
    platforms = [],
    userTexts = [],
    validatingId,
  }: {
    streaming?: boolean;
    awaitingPick?: boolean;
    stepTimes?: Record<string, number>;
    /** Partes de los turnos anteriores de la conversación. */
    previousParts?: unknown[];
    /** Estado real de la validación, desde Pendientes. */
    pendingItems?: ReadonlyArray<PendingState>;
    /** Plataformas registradas en la propiedad. */
    platforms?: ReadonlyArray<PlatformChoice>;
    /** Mensajes de la persona hasta este punto: ahí consta si ya eligió destino. */
    userTexts?: ReadonlyArray<string>;
    /** Validación que se acaba de pedir desde la tarjeta. */
    validatingId?: string;
  } = {}
): ProcessCard | null {
  const tools = parts.filter(isDynamicToolPart);
  const reportPart = [...tools].reverse().find((part) => part.toolName === PROCESS_REPORT_TOOL && succeeded(part));
  const report = reportPart ? readReport(reportPart.input) : null;
  const work = tools.filter((part) => part.toolName !== PROCESS_REPORT_TOOL);

  const steps = work.flatMap((part): ProcessStep[] => {
    if (part.toolName === PICK_TOOL) return [];
    if (succeeded(part)) {
      return [{ id: part.toolCallId, label: summarizeToolResult(dynamicToolPartToChatToolResult(part)), done: true, at: stepTimes[part.toolCallId] }];
    }
    // Un intento fallido es ruido interno; lo que está en curso sí se muestra.
    if (!streaming || finished(part) || part.state === 'output-error') return [];
    return [{ id: part.toolCallId, label: ACTIVE_TOOL_LABELS[part.toolName] ?? 'Trabajando en tu pedido', done: false }];
  });

  if (!report && !steps.length) return null;

  // No se da por hecho lo que falló: cuenta el último intento de cada herramienta.
  const lastByTool = new Map(work.filter((part) => finished(part) || part.state === 'output-error').map((part) => [part.toolName, part]));
  const somethingFailed = [...lastByTool.values()].some((part) => !succeeded(part));
  const registered = work.some((part) => part.toolName === REGISTERED_TOOL && succeeded(part));

  let status: ProcessStatus;
  if (streaming) status = 'running';
  else if (awaitingPick) status = 'pending';
  else status = report?.status ?? (registered ? 'completed' : 'in_review');
  if (status === 'completed' && (somethingFailed || !steps.length)) status = 'in_review';
  // Registrado y sin fallos: está hecho, y lo que sigue es validarlo, no responder en el chat.
  const readyToValidate = !streaming && !awaitingPick && registered && !somethingFailed;
  if (readyToValidate) status = 'completed';
  // Si todavía pide algo, no está terminado.
  else if (status === 'completed' && (report?.question || report?.request)) status = report.question ? 'in_review' : 'pending';

  const item = pendingItems.find((candidate) => candidate.entityId === registeredEntity(work));
  const platformChosen = platforms.some((choice) => userTexts.some((message) => message.includes(choice.alias)));

  return {
    status,
    title: report?.title ?? (streaming ? 'Trabajando en tu pedido' : registered ? 'Seguimiento listo para validar' : 'Revisión del pedido'),
    summary: report?.summary ?? '',
    steps,
    stages: buildStages(
      [...previousParts.filter(isDynamicToolPart), ...work],
      steps,
      new Map(work.map((part) => [part.toolCallId, part.toolName])),
      streaming
    ).map((stage): ProcessStage => {
      if (stage.id === 'platform') {
        if (!platforms.length) return { ...stage, status: 'skipped', note: 'Sin plataformas registradas' };
        return { ...stage, status: platformChosen && registered ? 'done' : 'pending' };
      }
      if (stage.id !== 'qa' || !item) return stage;
      const status: StageStatus = item.rejectedAt
        ? 'problem'
        : item.qaStatus === 'approved'
          ? 'done'
          : item.qaStatus !== 'pending'
            ? 'problem'
            : item.id === validatingId
              ? 'running'
              : 'pending';
      return { ...stage, status };
    }),
    platformChoices: readyToValidate && !platformChosen ? [...platforms] : [],
    validateItemId: item && item.qaStatus !== 'approved' && !item.rejectedAt ? item.id : undefined,
    question: streaming || readyToValidate ? undefined : report?.question,
    // Una sola forma de responder: si hay opciones, no se muestra además un campo.
    request: streaming || readyToValidate || report?.question ? undefined : report?.request,
    details: report?.details ?? [],
    readyToValidate,
  };
}
