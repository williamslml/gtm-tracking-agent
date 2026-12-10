/**
 * Pendientes y QA: items, contratos entre propiedades, políticas de ubicación de tags y selección visual.
 */
import { sqliteTable, text, integer, primaryKey, index } from 'drizzle-orm/sqlite-core';
import { organization } from './auth.js';
import { gtmProperties } from './properties.js';

export const pendingItems = sqliteTable(
  'pending_items',
  {
    id: text('id').primaryKey(),
    // Nullable a propósito: se agregó después de que la tabla ya tenía filas
    // (ver drizzle/, migración de M3-audit) — SQLite no permite agregar una
    // columna NOT NULL sin default a una tabla con datos. Todo pending_item
    // nuevo la trae siempre (gtm_register_pending_item la exige). Antes de
    // esto, GET /api/pending-items/:id/qa-result no tenía forma de verificar
    // el rol por propiedad — pending_items solo guardaba workspaceId, y un
    // workspace aislado no resuelve a ninguna propiedad en ningún otro lado.
    propertyAlias: text('property_alias'),
    workspaceId: text('workspace_id').notNull(),
    entityType: text('entity_type', { enum: ['tag', 'trigger', 'variable'] }).notNull(),
    entityId: text('entity_id').notNull(),
    entityName: text('entity_name').notNull(),
    requestedAt: integer('requested_at', { mode: 'timestamp' }).notNull(),
    // 'manual_required': la automatización de Playwright se topó con un
    // bloqueo externo (CAPTCHA, detección de bot, o la navegación nunca
    // resolvió — ver classifyFailure/'external_block', src/qa/failure-classifier.ts)
    // y nunca se reintenta a ciegas contra el mismo bloqueo — queda igual
    // que 'paused': ni éxito ni error de configuración, esperando que un
    // humano lo confirme (a mano o con el preview manual, ver ARCHITECTURE.md 7.7).
    qaStatus: text('qa_status', { enum: ['pending', 'approved', 'in_review', 'paused', 'manual_required'] })
      .notNull()
      .default('pending'),
    qaSpec: text('qa_spec', { mode: 'json' }),
    lastQaResult: text('last_qa_result', { mode: 'json' }),
    // La IA lo completa al registrar el item (gtm_register_pending_item) —
    // ve el tag recién configurado con contexto real, algo que el ciclo de
    // QA (100% mecánico, ver src/qa/run-qa-cycle.ts) nunca tiene. Se
    // fusiona en published_events_catalog.parameters recién al publicar
    // (src/catalog/reconcile.ts), nunca se lee directo desde acá.
    parameterDescriptions: text('parameter_descriptions', { mode: 'json' }),
    // "Rechazado" del Detalle de Validación — deliberadamente NO es un valor
    // de qa_status (decisión ya tomada: el rechazo es bitácora, ver
    // src/approval/rejections.ts), sino una marca opcional que POST /reject
    // les setea a todos los items del workspace rechazado y run-qa les
    // limpia al volver a correr. El enum qa_status queda en
    // pending|approved|in_review|paused; la UI muestra "Rechazado" cuando
    // rejected_at no es null (con prioridad sobre qa_status).
    rejectedAt: integer('rejected_at', { mode: 'timestamp' }),
    rejectedNote: text('rejected_note'),
    // Cuándo pasó QA la última vez (qa_status pasó a 'approved') — columna
    // de "Fecha de revisión" en Aprobación. `requested_at` es cuándo se
    // PIDIÓ, no cuándo se aprobó; no había ninguna columna con esto.
    // Nullable: nunca se aprobó, o no se toca en otros estados.
    reviewedAt: integer('reviewed_at', { mode: 'timestamp' }),
    // Preview 1 manual (ARCHITECTURE.md 7.8/7.9, botón "Generar preview
    // manual" en un item `manual_required`) — auditoría de la última corrida
    // manual: qué vio el humano, quién la disparó y cuándo. Separado de
    // `last_qa_result` (que sigue siendo el resultado de LA AUTOMATIZACIÓN,
    // el motivo del bloqueo) para no perder ese contexto al pisarlo.
    manualPreviewResult: text('manual_preview_result', { mode: 'json' }),
    manualPreviewAt: integer('manual_preview_at', { mode: 'timestamp' }),
    manualPreviewBy: text('manual_preview_by'),
    // Aprobación manual (POST .../pending-items/:id/approve-manually,
    // approver+): la única vía para sacar un item de `manual_required`
    // cuando el bloqueo de Playwright es persistente y el ciclo automático
    // nunca va a pasar — sin esto, un item así queda pausado para siempre al
    // publicar (ver `qa/routes.ts` y `approval/publish-split.ts`).
    // `manualApprovalNote` es obligatorio a nivel API (no acá, por la misma
    // razón que `rejectedNote` es nullable: filas legacy). Nunca se usa para
    // otro estado que no sea `manual_required` — no es un atajo general para
    // saltear QA.
    manualApprovalNote: text('manual_approval_note'),
    manualApprovedBy: text('manual_approved_by'),
    manualApprovedAt: integer('manual_approved_at', { mode: 'timestamp' }),
    // Foto del elemento tomada al DESCUBRIRLO (browser_find_element o
    // browser_request_manual_pick con purpose 'discover'), no durante QA —
    // ver ARCHITECTURE.md junto a "Selección visual asistida". `screenshot`
    // es base64, `source` distingue si la tomó Playwright solo o un humano
    // vía el picker del SDK. Nullable: el modelo no siempre reenvía el id de
    // descubrimiento (best-effort, ver gtm_register_pending_item).
    discoveryScreenshot: text('discovery_screenshot', { mode: 'json' }),
  },
  // Gap real cerrado en auditoría: sin índice, cualquier consulta de "items
  // acumulados de esta propiedad" (workspace acumulado, catálogo) hacía
  // table scan completo de pending_items.
  (table) => [index('pending_items_property_alias_idx').on(table.propertyAlias)]
);

export const eventContracts = sqliteTable(
  'event_contracts',
  {
    id: text('id').primaryKey(),
    eventName: text('event_name').notNull(),
    emitterProperty: text('emitter_property').notNull(),
    emitterItemId: text('emitter_item_id').references(() => pendingItems.id),
    receiverProperty: text('receiver_property').notNull(),
    receiverItemId: text('receiver_item_id').references(() => pendingItems.id),
    parametersSchema: text('parameters_schema', { mode: 'json' }).notNull(),
    mechanism: text('mechanism', { enum: ['dataLayer', 'postMessage', 'server_side'] }).notNull(),
  },
  // Gap real cerrado en auditoría: listEventContracts()/findConfirmedContractForItem()
  // (src/gtm/contracts.ts) filtran por cada lado del contrato — sin índice,
  // table scan completo en cada carga de QA cruzado.
  (table) => [
    index('event_contracts_emitter_property_idx').on(table.emitterProperty),
    index('event_contracts_receiver_property_idx').on(table.receiverProperty),
  ]
);

/**
 * Política de en qué propiedad crear cada TIPO de tag, para orgs que
 * separan contenedores por límite de espacio de GTM (uno solo para Custom
 * HTML, otro solo para plantillas/triggers que escuchan el evento — ver
 * ARCHITECTURE.md sección 12.5). Solo tiene sentido con 2+ propiedades — la
 * UI la oculta con 1 sola (`apps/frontend/components/tag-placement-policy-card.tsx`).
 * Una fila por organización (no por usuario): es una convención compartida
 * de todo el equipo, no una preferencia personal.
 *
 * Con `mode='split_by_type'` los pares concretos viven en
 * `tag_placement_policy_pairs` (1 fila por par): como solo pueden haber 2
 * propiedades activas a la vez por organización, cada par asigna una
 * propiedad al rol "Custom HTML" y otra al rol "Plantillas/triggers", y la
 * organización puede tener varios pares (otros contenedores que agregue
 * después). Un alias nunca puede repetirse entre pares: cada propiedad tiene
 * un solo rol.
 */
export const tagPlacementPolicies = sqliteTable('tag_placement_policies', {
  organizationId: text('organization_id')
    .primaryKey()
    .references(() => organization.id, { onDelete: 'cascade' }),
  mode: text('mode', { enum: ['independent', 'split_by_type'] })
    .notNull()
    .default('independent'),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
    .$onUpdate(() => new Date())
    .notNull(),
});

/**
 * Un par concreto de la política de ubicación por tipo de tag: qué propiedad
 * recibe los tags Custom HTML y qué propiedad recibe las plantillas/triggers
 * de un mismo par de contenedores. PK compuesta (organization_id, position):
 * el orden de los pares es parte del dato (la UI los muestra en ese orden y
 * el chat los inyecta en ese orden en el system prompt). `position` parte de
 * la PK evita duplicados aunque el cliente reenvíe el mismo par.
 */
export const tagPlacementPolicyPairs = sqliteTable(
  'tag_placement_policy_pairs',
  {
    organizationId: text('organization_id')
      .notNull()
      .references(() => tagPlacementPolicies.organizationId, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    customHtmlProperty: text('custom_html_property').references(() => gtmProperties.alias),
    listenerProperty: text('listener_property').references(() => gtmProperties.alias),
  },
  (table) => [
    primaryKey({ columns: [table.organizationId, table.position] }),
    index('tag_placement_policy_pairs_html_prop_idx').on(table.customHtmlProperty),
    index('tag_placement_policy_pairs_listener_prop_idx').on(table.listenerProperty),
  ]
);

/**
 * Selección visual asistida cuando el sitio bloquea la automatización (ver
 * ARCHITECTURE.md, sección junto a QA manual) — el token de un solo uso del
 * link "Abrir selector en el sitio". `id` es el propio token (randomUUID,
 * impredecible, como `approval_records.id`). `status`/`expiresAt` se
 * verifican DENTRO del `WHERE` al consumir (`consumeElementPick`,
 * `browser/element-picks.ts`), mismo patrón atómico que
 * `verifyAndConsumeApprovalRecord` — nunca un SELECT seguido de un UPDATE
 * separado.
 *
 * Esta es la primera tabla de este proyecto donde la fila la completa
 * (`result`) un sitio de un TERCERO (el cliente), vía una ruta HTTP sin
 * sesión (`POST /api/element-picks/:id`, `browser/element-pick-routes.ts`)
 * — el token en sí es la única autorización, no hay usuario ni rol
 * involucrado en ese request.
 */
export const elementPicks = sqliteTable(
  'element_picks',
  {
    id: text('id').primaryKey(),
    propertyAlias: text('property_alias').notNull(),
    baseUrl: text('base_url').notNull(),
    triggerType: text('trigger_type', {
      enum: ['click', 'view', 'form-submit', 'storage-change', 'network', 'postmessage'],
    }).notNull(),
    // 'discover': buscar sección/elemento antes de que exista ningún tag.
    // 'validate': probar un EventConfig ya armado (reemplaza Preview 1 cuando
    // está bloqueado) — en ese caso draftEventConfig es obligatorio.
    purpose: text('purpose', { enum: ['discover', 'validate'] }).notNull(),
    draftEventConfig: text('draft_event_config', { mode: 'json' }),
    status: text('status', { enum: ['pending', 'fulfilled'] }).notNull().default('pending'),
    result: text('result', { mode: 'json' }),
    // Foto (base64) que el picker del SDK captura con getDisplayMedia cuando
    // purpose es 'discover' — a propósito NUNCA viaja dentro de `result`:
    // ese campo se serializa tal cual en un mensaje oculto al chat
    // (chat-panel.tsx), y un base64 ahí infla tokens en cada turno siguiente.
    // Se lee aparte, solo al registrar el pending item (discovery-screenshot.ts).
    screenshot: text('screenshot'),
    requestedBy: text('requested_by').notNull(),
    createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
    expiresAt: integer('expires_at', { mode: 'timestamp' }).notNull(),
    fulfilledAt: integer('fulfilled_at', { mode: 'timestamp' }),
  },
  // Para consultas de telemetría (conteo/tasa de completado por propiedad,
  // ver DATABASE.md) — mismo patrón que rejections/publishHistory.
  (table) => [index('element_picks_property_alias_idx').on(table.propertyAlias)]
);
