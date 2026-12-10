/** Formas de respuesta del backend consumidas por `ui/` — ver API.md/DATABASE.md para el detalle completo de cada tabla/tool. */

/** GET /api/properties/:alias/workspaces — todos los workspaces del contenedor, no solo el activo (incluye workspaces aislados, REQUIREMENTS.md 1.4). */
export interface Workspace {
  workspaceId: string;
  name: string;
}

export interface GtmProperty {
  alias: string;
  accountId: string;
  containerId: string;
  credentialsRef: string;
  activeWorkspaceId: string | null;
  qaEnvironmentId: string | null;
  organizationId: string | null;
  /** `publicId` real del contenedor (`GTM-XXXXXXX`) — null para propiedades registradas antes de este campo. */
  containerPublicId: string | null;
  /** Dominio real del sitio — obligatorio al conectar, editable después desde el popup de detalles. Null solo para propiedades registradas antes de este campo. */
  baseUrl: string | null;
  /** Contexto libre sobre el sitio (qué tipo de web es, a qué se dedica) — "Knowledge" (ver ARCHITECTURE.md 12.6), le permite al modelo aplicar el vocabulario global de la organización a esta propiedad puntual. Editable desde el popup de detalles, nunca obligatorio. */
  description: string | null;
  /** Formas de etiquetar que admite (ver backend gtm/tagging-style.ts): el SDK de tracking, las etiquetas directas de Tag Manager o las dos. Nunca vacío; las propiedades anteriores a este campo quedan en `["sdk"]`. */
  taggingStyles: TaggingStyle[];
}

/** `sdk`: código de seguimiento propio + Custom HTML. `native`: la etiqueta de la plataforma disparada por los activadores de Tag Manager. */
export type TaggingStyle = 'sdk' | 'native';

/** GET /api/properties/:alias/tagging-styles/suggestion — cómo está etiquetado hoy el contenedor (solo lectura). */
export interface TaggingStyleSuggestion {
  sdkInstalled: boolean;
  sdkEventCount: number;
  nativeEventCount: number;
  nativeExamples: Array<{ tagName: string; eventName: string | null; triggerType: string }>;
  suggestedStyles: TaggingStyle[];
  allowedStyles: TaggingStyle[];
  /** `false` si el contenedor todavía no tiene una versión publicada (o no se pudo leer). */
  liveVersionRead: boolean;
}

/** GET /api/gtm-onboarding/accounts — wizard de onboarding, ver src/gtm/onboarding-routes.ts. */
export interface GtmAccount {
  accountId: string;
  name: string;
}

/** GET /api/gtm-onboarding/accounts/:accountId/containers */
export interface GtmContainer {
  containerId: string;
  name: string;
  publicId: string;
}

/** GET/POST/DELETE /api/properties/:alias/access — ver src/access/property-access.ts (M2, plan de multitenancy). */
export type PropertyRole = 'viewer' | 'editor' | 'approver' | 'admin';

export interface PropertyAccessGrant {
  userId: string;
  email: string;
  role: PropertyRole;
}

/** Respuesta de POST /api/users/:userId/chat — ver src/ai/chat.ts (runChatTurn). */
export interface ChatToolResult {
  toolCallId: string;
  toolName: string;
  args?: unknown;
  result?: unknown;
}

/** Fila de pending_items — Panel de pendientes (REQUIREMENTS.md "③"). */
export type PendingItemQaStatus = 'pending' | 'approved' | 'in_review' | 'paused' | 'manual_required';

export interface PendingItem {
  id: string;
  workspaceId: string;
  entityType: 'tag' | 'trigger' | 'variable';
  entityId: string;
  entityName: string;
  requestedAt: string;
  qaStatus: PendingItemQaStatus;
  qaSpec: unknown;
  /** Ver src/qa/run-qa-cycle.ts — `reason` es la explicación en lenguaje simple; el resto es el resultado crudo de Playwright, no apto para mostrar tal cual. */
  lastQaResult: { reason?: string; error?: string } | null;
  /** Marca "Rechazado" que POST /reject les setea a los items del workspace rechazado (independiente de qaStatus). Ver src/approval/routes.ts. */
  rejectedAt?: string | null;
  rejectedNote?: string | null;
  /** Cuándo pasó QA la última vez (qaStatus pasó a 'approved') — "Fecha de revisión" en Aprobación. `null` si nunca se aprobó. */
  reviewedAt?: string | null;
  /** Auditoría de Preview 1 manual y de la aprobación manual (ARCHITECTURE.md 7.8/7.9) — ver QaResult, mismos campos. */
  manualPreviewResult?: unknown;
  manualPreviewAt?: string | null;
  manualPreviewBy?: string | null;
  manualApprovalNote?: string | null;
  manualApprovedBy?: string | null;
  manualApprovedAt?: string | null;
}

export interface RunQaResponse {
  containerVersionId: string | null;
  queued: number;
}

/** Espejo de src/browser/types.ts (Interaction) — los pasos que efectivamente se reproducen antes de esperar el evento. */
export type QaInteraction =
  | { type: 'goto'; url: string }
  | { type: 'click'; selector: string }
  | { type: 'fill'; selector: string; value: string }
  | { type: 'wait'; ms: number };

/** Espejo de src/gtm/types.ts (QASpec) — lo que gtm_register_pending_item registró y lo que realmente corrió Playwright. Base real del timeline de DebugView (entity-debugview-dialog.tsx, compartido entre Pendientes y Aprobación), nunca inventado. */
export interface QaSpec {
  baseUrl: string;
  interactions: QaInteraction[];
  expectedEvent: string;
  /** Ausente en items registrados antes de Preview 1 — el botón "Abrir QA manual" queda deshabilitado para esos. */
  eventConfig?: Record<string, unknown>;
}

/**
 * Legado: resultado de la corrida automatizada que el botón "Generar
 * preview manual" disparaba server-side antes de la corrección (ver
 * manual-qa-link.ts) — un humano abriendo el link real nunca produce un
 * resultado estructurado como este, solo filas viejas de antes del cambio
 * pueden traerlo. Se mantiene el tipo para no romper esas filas.
 */
export interface PreviewEventResult {
  passed: boolean;
  expectedEvent: string;
  observedDataLayer?: Array<{ event?: string; [key: string]: unknown }>;
  error?: string;
}

/** GET /api/pending-items/:id/qa-result — ver src/browser/types.ts (QASuiteResult) y src/qa/run-qa-cycle.ts (agrega `reason`). */
export interface QaResult {
  itemId: string;
  entityName: string;
  qaStatus: PendingItemQaStatus;
  lastQaResult: {
    passed?: boolean;
    expectedEvent?: string;
    observedDataLayer?: Array<{ event?: string; [key: string]: unknown }>;
    error?: string;
    reason?: string;
  } | null;
  /** Marca "Rechazado" que POST /reject les setea a los items del workspace rechazado (independiente de qaStatus). Ver src/approval/routes.ts. */
  rejectedAt: string | null;
  rejectedNote: string | null;
  /** Ausente en fixtures/legado sin spec conocido — tratar igual que `null` (sin datos reales de timeline). */
  qaSpec?: QaSpec | null;
  /**
   * Auditoría de QA manual (ARCHITECTURE.md 7.8/7.9) — quién y cuándo abrió
   * el link de QA manual en su propio navegador. `manualPreviewResult`
   * siempre es `null` para links abiertos después de la corrección (nunca
   * hay un resultado automatizado que registrar); puede venir con datos en
   * filas viejas, ver PreviewEventResult.
   */
  manualPreviewResult?: PreviewEventResult | null;
  manualPreviewAt?: string | null;
  manualPreviewBy?: string | null;
  /** Auditoría de la aprobación manual (ARCHITECTURE.md 7.9, escape valve de `manual_required`) — null si el item nunca pasó por ahí. */
  manualApprovalNote?: string | null;
  manualApprovedBy?: string | null;
  manualApprovedAt?: string | null;
  /**
   * Foto tomada al DESCUBRIR el elemento (browser_find_element o
   * browser_request_manual_pick, purpose 'discover') — NUNCA evidencia de
   * QA, ver gtm/discovery-screenshot.ts. `screenshot` es base64 sin el
   * prefijo data:. Solo viaja en este endpoint de detalle, nunca en el
   * listado de pending items (evita inflar ese polling con imágenes).
   */
  discoveryScreenshot?: { screenshot: string; capturedAt: string; source: 'automatic' | 'manual' } | null;
}

/** Ver src/approval/diff.ts (computeWorkspaceDiff) — Panel de aprobación (REQUIREMENTS.md "④"). */
export interface GtmEntity {
  entityType: 'tag' | 'trigger' | 'variable';
  entityId: string;
  name: string;
  raw: unknown;
}

export interface ContainerState {
  tags: GtmEntity[];
  triggers: GtmEntity[];
  variables: GtmEntity[];
}

/** Una línea del diff de texto plano — forma de `Change` del paquete `diff`. */
export interface DiffChange {
  value: string;
  added?: boolean;
  removed?: boolean;
}

export interface CustomHtmlDiff {
  tagId: string;
  tagName: string;
  changes: DiffChange[];
}

export interface WorkspaceDiff {
  live: ContainerState;
  /** El backend distingue un live vacío real de una lectura fallida de GTM. */
  liveStatus?: 'available' | 'never_published' | 'unavailable';
  workspace: ContainerState;
  delta: unknown;
  customHtmlDiffs: CustomHtmlDiff[];
  /** Por entityId, solo para tags actualmente pausados — REQUIREMENTS.md "④": "qué queda pausado y por qué". */
  pauseReasons: Record<string, string>;
}

/** GET /api/properties/:alias/rejections — REQUIREMENTS.md "④", "rechazar/pedir ajustes". */
export interface Rejection {
  id: string;
  propertyAlias: string;
  workspaceId: string;
  rejectedBy: string;
  rejectedAt: string;
  note: string | null;
}

/** Ver DATABASE.md, tabla event_contracts, y ARCHITECTURE.md sección 12 — orden sugerido de publicación cross-propiedad (REQUIREMENTS.md "④"). */
export interface EventContract {
  id: string;
  eventName: string;
  emitterProperty: string;
  emitterItemId: string | null;
  receiverProperty: string;
  receiverItemId: string | null;
  parametersSchema: unknown;
  mechanism: 'dataLayer' | 'postMessage' | 'server_side';
}

/** Ver DATABASE.md, tabla published_events_catalog — Catálogo de eventos (REQUIREMENTS.md "⑤"). */
export type CatalogStatus = 'active' | 'rolled_back';

export interface CatalogParameter {
  name: string;
  source: string;
  type: string;
  /**
   * Descripción en criollo de qué representa este parámetro EN ESTE evento
   * puntual (ej. "Moneda de la compra"). La completa la IA al registrar el
   * tag para QA (`gtm_register_pending_item`, `parameterDescriptions`) y se
   * fusiona acá al publicar (`src/catalog/reconcile.ts`); editable a mano
   * después vía `PUT .../catalog/:id/parameters/:name` (agrega/corrige,
   * nunca borra). Sandbox (`lib/demo-data.ts`) simula el mismo flujo real,
   * no es la única fuente.
   */
  description?: string;
}

export interface CatalogRow {
  id: string;
  propertyAlias: string;
  eventName: string;
  tagName: string;
  tagType: string | null;
  triggerName: string;
  triggerType: string | null;
  triggerCondition: string;
  triggerConditionDetail: string | null;
  parameters: CatalogParameter[];
  status: CatalogStatus;
  containerVersionId: string;
  publishedAt: string;
  approvedBy: string;
  qaEvidenceUrl: string | null;
  /**
   * Salud del evento publicado (validación en vivo + Monitoreo + corrección
   * abierta). `null` en filas revertidas; puede faltar en Sandbox.
   */
  health?: CatalogEventHealth | null;
}

/** Estado de una palabra, el mismo en Catálogo y Monitoreo (ver lib/event-status.ts). */
export type EventStatus = 'activo' | 'degradado' | 'fallido' | 'pendiente' | 'inactivo';

export type ValidationOutcome = 'passed' | 'failed' | 'unavailable';

export interface CatalogEventHealth {
  status: EventStatus;
  possibleFalseAlarm: boolean;
  reason: string | null;
  lastAttemptOutcome: ValidationOutcome | null;
  lastOutcome: 'passed' | 'failed' | null;
  lastValidatedAt: string | null;
  lastAttemptAt: string | null;
  lastCheckedVia: 'datalayer' | 'network' | 'both' | null;
  frequencyHours: number;
  frequencyOverride: number | null;
  ga4Status: 'normal' | 'degradado' | 'caido' | 'sin_datos' | null;
  queued: boolean;
  correctionStartedAt: string | null;
}

export interface CatalogValidationEvidence {
  pageUrl: string;
  observedEvents: string[];
  platformHits: Array<{ platform: string; event: string | null; accountId: string | null }>;
  pageErrors: string[];
  failedRequests: string[];
  technicalDetail: string | null;
  /** Hits capturados y abortados: ninguno llegó a la plataforma. */
  blockedPlatformHits?: number;
  /** Envíos al sitio abortados (formularios, compras) para no crear registros reales. */
  blockedSiteRequests?: Array<{ method: string; url: string }>;
}

export interface CatalogValidationResult {
  id: string;
  catalogEventId: string;
  propertyAlias: string;
  trigger: 'manual' | 'scheduled' | 'ga4_drop';
  requestedBy: string | null;
  startedAt: string;
  finishedAt: string;
  outcome: ValidationOutcome;
  reason: string;
  checkedVia: 'datalayer' | 'network' | 'both' | null;
  evidence: CatalogValidationEvidence | null;
  possibleFalseAlarm: boolean;
}

export interface CatalogHealthSummary {
  failed: number;
  degraded: number;
  pending: number;
  failedEvents: Array<{ id: string; propertyAlias: string; eventName: string; reason: string | null }>;
}

export interface CatalogFilters {
  propertyAlias?: string;
  status?: CatalogStatus;
  sinceDate?: string;
  untilDate?: string;
  search?: string;
  /** Detalle de una versión puntual del Historial (history-detail-dialog.tsx). */
  containerVersionId?: string;
  /** Filas con al menos un parámetro sin `description` — sentinel "Incompleto" del selector de Estado en catalog-panel.tsx, no un status real. */
  missingDescription?: boolean;
  /** Estado de una palabra (validación en vivo + Monitoreo). */
  health?: EventStatus;
}

/** Ver src/gtm/folder-sync.ts (PLAN carpeta GTM Tracking Agent + Sincronizar) — algo que está en la carpeta del agente en GTM pero todavía no se gestiona desde acá. */
export interface DiscoveredEntity {
  entityType: 'tag' | 'trigger' | 'variable';
  entityId: string;
  name: string;
}

export interface FolderSyncResult {
  removedCount: number;
  discovered: DiscoveredEntity[];
}

export type CatalogExportFormat = 'xlsx' | 'csv';

/** Panel de conexión (REQUIREMENTS.md "①") — ver src/ai/adapter.ts (UserModelConfigView) y src/ai/models-catalog.ts. */
export type AiProvider = 'claude' | 'gemini' | 'openai' | 'deepseek' | 'openrouter' | 'chatgpt';
/** Proveedores que se conectan con una API key. ChatGPT usa la suscripción de la persona. */
export type ApiKeyProvider = Exclude<AiProvider, 'chatgpt'>;

export type ModelConfigView =
  | { connected: false }
  | {
      connected: true;
      provider: AiProvider;
      selectedModel: string;
      maskedApiKey: string;
      connectedAt: string;
      updatedAt: string;
    };

export interface ModelOption {
  id: string;
  displayName: string;
  recommended: boolean;
}

/** Preferencias de notificación (REQUIREMENTS.md "⑦") — ver src/notifications/preferences.ts. */
export interface NotificationPreferences {
  userId: string;
  email: string | null;
  /** Segundo destinatario opcional — recibe siempre lo mismo que `email`, no es un fallback por rebote. */
  secondaryEmail: string | null;
  notifyApprovalReady: boolean;
  notifyPublished: boolean;
  /** Monitoreo GA4, Fase 4 (D11 del plan GA4) — default ON, mismo criterio que las dos de arriba. */
  notifyGa4Alerts: boolean;
  /** Validación en vivo del Catálogo: un evento publicado falló. Default ON. */
  notifyValidationFailures?: boolean;
}

/** Fila de publish_history — Historial de publicaciones (REQUIREMENTS.md "⑥"). Ordenado por publishedAt desc: la fila [0] es la versión vigente. */
export interface PublishHistoryEntry {
  id: string;
  propertyAlias: string;
  containerVersionId: string;
  publishedAt: string;
  approvedBy: string;
  isRollback: boolean;
  rolledBackFromVersionId: string | null;
  /** Borrado real con plazo de 30 días, cancelable (ver src/rollback/publish-history-deletion.ts). Null si no está pedido. */
  deletedAt: string | null;
  daysUntilDeletion: number | null;
}
