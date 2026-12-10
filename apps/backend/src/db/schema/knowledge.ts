/**
 * Base de conocimiento de eventos y parámetros por organización.
 */
import { sqliteTable, text, integer, primaryKey, index } from 'drizzle-orm/sqlite-core';
import { organization } from './auth.js';

/**
 * "Knowledge" — vocabulario GLOBAL de la organización (nunca por propiedad,
 * decisión explícita: es independiente de `published_events_catalog`/
 * `event_contracts`, que registran lo ya publicado; esto es guía
 * prescriptiva, sirve para un evento que todavía no existe). Mismo espíritu
 * que un "tracking plan" (Avo, Segment Protocols): un vocabulario cerrado
 * que se reusa en todas las propiedades, para forzar consistencia entre
 * eventos en vez de que cada uno tenga sus propios nombres — `gtm/knowledge.ts`
 * inyecta esta lista en el system prompt (`ai/chat.ts`) junto con la
 * `description` de cada propiedad, para que el modelo sepa CÓMO aplicar el
 * vocabulario global a cada sitio en particular.
 *
 * A diferencia de `tag_placement_policies`, no hace falta una tabla padre
 * con "modo": son 2 listas planas simples, sin más estructura. Edición
 * exclusiva desde la UI (pedido explícito: nunca una tool MCP que el modelo
 * pueda usar para escribir acá — es contenido de gobierno deliberado por un
 * humano, el chat solo LEE). Tope server-side de `MAX_KNOWLEDGE_EVENTS`/
 * `MAX_KNOWLEDGE_PARAMETERS` (`gtm/knowledge.ts`) — mantiene el bloque
 * inyectable completo en cada turno sin necesitar búsqueda/resumen.
 */
export const knowledgeEvents = sqliteTable(
  'knowledge_events',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').notNull(),
    // Sembrado automáticamente al crear la organización (ver
    // gtm/knowledge-seed.ts) — 'ecommerce'
    // (los 15 eventos de GA4 ecommerce): ni se editan ni se borran, son el
    // formato estándar con parámetros obligatorios fijos. 'standard' (los 13
    // eventos GA4 no-ecommerce): se editan, no se borran. 'custom'
    // (personalizados/SaaS/adicionales del seed, y cualquier evento que cree
    // la organización después): libre, igual que antes de este campo.
    protectionLevel: text('protection_level', { enum: ['ecommerce', 'standard', 'custom'] })
      .notNull()
      .default('custom'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [index('knowledge_events_organization_id_idx').on(table.organizationId)]
);

export const knowledgeParameters = sqliteTable(
  'knowledge_parameters',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').notNull(),
    // Nunca un tipo de programación (string/number/boolean) — el usuario
    // final no es developer, esto describe cómo lo espera la plataforma de
    // tracking (GA4/GTM), no el tipo de JS. Nullable: nunca se fuerza
    // retroactivamente sobre parámetros ya cargados (mismo criterio que
    // cualquier campo de contexto de este proyecto — `baseUrl`,
    // `gtm_properties.description`).
    type: text('type', { enum: ['text', 'number', 'currency', 'date', 'product_list'] }),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [index('knowledge_parameters_organization_id_idx').on(table.organizationId)]
);

/**
 * Relación muchos-a-muchos evento↔parámetro (pedido explícito: "en vez de 2
 * listas separadas, un evento elige cuáles parámetros globales lleva" — los
 * parámetros SIGUEN siendo un vocabulario global compartido entre eventos,
 * esto solo registra qué subconjunto usa cada uno). PK compuesta
 * (event_id, parameter_id) evita duplicados; `organization_id`
 * denormalizado (mismo patrón que `tag_placement_policy_pairs`) para poder
 * filtrar/mutar con `organizationId` DENTRO del `WHERE` sin un join extra —
 * mismo motivo de seguridad que el resto de Knowledge (ver el comentario de
 * `knowledgeEvents` arriba). `ON DELETE CASCADE` en ambas FKs: borrar un
 * evento o un parámetro limpia sus asociaciones solo, sin tocar
 * `deleteKnowledgeEvent`/`deleteKnowledgeParameter`.
 */
export const knowledgeEventParameters = sqliteTable(
  'knowledge_event_parameters',
  {
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    eventId: text('event_id')
      .notNull()
      .references(() => knowledgeEvents.id, { onDelete: 'cascade' }),
    parameterId: text('parameter_id')
      .notNull()
      .references(() => knowledgeParameters.id, { onDelete: 'cascade' }),
    // Opcionalidad de ESTE par evento-parámetro (nunca del parámetro en
    // general — ej. `value` es opcional en generate_lead pero no en
    // purchase), sembrada por defecto (ver gtm/knowledge-seed.ts). El chat la usa para saber qué puede omitir
    // sin romper la medición (`ai/chat.ts`, buildSystemPrompt) — y es la
    // base real de qué parámetros quedan protegidos en un evento
    // 'ecommerce': obligatorio (false) en al menos uno de esos eventos =
    // protegido, ver isProtectedForEcommerce en gtm/knowledge.ts.
    isOptional: integer('is_optional', { mode: 'boolean' }).notNull().default(false),
  },
  (table) => [
    primaryKey({ columns: [table.eventId, table.parameterId] }),
    index('knowledge_event_parameters_organization_id_idx').on(table.organizationId),
    index('knowledge_event_parameters_parameter_id_idx').on(table.parameterId),
  ]
);
