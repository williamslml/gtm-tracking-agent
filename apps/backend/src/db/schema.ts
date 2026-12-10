/**
 * Drizzle schema. Ver DATABASE.md para el diagrama ER completo.
 *
 * Fase 1 agregó `gtm_properties` y `agent_managed_entities`. Fase 2 agregó
 * `user_model_config` (selector de modelo de IA, ver DATABASE.md sección
 * `user_model_config` y SECURITY.md 15.4). Fase 3 agregó `event_contracts`
 * (contrato de evento entre dos propiedades, ver ARCHITECTURE.md 12.2), en
 * ese momento sin la FK a `pending_items` porque esa tabla no existía
 * todavía. Fase 4 agrega `pending_items` (items acumulados con estado de
 * QA, ver `gtm_register_pending_item` y el bucle de reintento por item vía
 * Inngest) y ahora sí conecta la FK de `event_contracts` que documenta
 * DATABASE.md.
 * Fase 5 agregó `approval_records` (el registro de aprobación humana que
 * gtm_publish_version/gtm_rollback_to_version verifican server-side — ver
 * CLAUDE.md, regla no negociable), `publish_history` y
 * `published_events_catalog` (ambas ya documentadas en DATABASE.md).
 * `approval_records` NO estaba documentada en DATABASE.md — fue un gap real
 * del diseño original, agregado y retro-documentado en ese momento.
 * Fase 6 agrega `notification_preferences` (ya documentada en DATABASE.md),
 * usada por src/notifications/preferences.ts.
 * Post-UI: `agent_managed_entities` gana `pause_reason` (por qué se pausó
 * un tag, ver gtm_pause_tag) y se agrega `rejections` (bitácora de
 * "rechazar/pedir ajustes" del Panel de aprobación — deliberadamente
 * separada de `approval_records`, ver su comentario).
 * M1 (multitenancy) agrega las tablas de Better Auth (`user`, `session`,
 * `account`, `verification`, generadas con `npx @better-auth/cli@latest
 * generate` contra src/auth/auth.ts — no se escriben a mano, ver ese
 * comando si hace falta regenerarlas) más las del plugin Organization
 * (`organization`, `member`, `invitation`). `gtm_properties` gana
 * `organization_id` (nullable durante la migración de datos existente —
 * `src/auth/migrate-default-org.ts` cubría el auto-alta del primer usuario
 * a la organización default; se sacó cuando el registro pasó a crear/unirse
 * a una organización explícitamente, ver ARCHITECTURE.md). `property_access` (rol granular
 * por propiedad, lo que Better Auth no cubre — ver el plan de
 * multitenancy) es tarea de M2, todavía no existe.
 * Login con Google + OAuth self-service de GTM agrega `gtm_property_credentials`
 * (qué credencial usa cada propiedad — Service Account compartida u OAuth
 * por-cliente vía `account`, ver DATABASE.md).
 *
 * Dialecto: SQLite en desarrollo (sqlite-core) — ver TECH_STACK.md. El
 * cambio a PostgreSQL en producción se resuelve cuando la app lo necesite,
 * sin duplicar el schema (Drizzle usa el mismo dialecto de API).
 */

// Las tablas viven por dominio en ./schema/; este archivo las reexporta para
// que `import * as schema from './schema.js'` y drizzle-kit vean todo.
export * from './schema/auth.js';
export * from './schema/organizations.js';
export * from './schema/properties.js';
export * from './schema/pending.js';
export * from './schema/knowledge.js';
export * from './schema/publishing.js';
export * from './schema/ga4.js';
export * from './schema/container-roles.js';
export * from './schema/catalog-validation.js';
