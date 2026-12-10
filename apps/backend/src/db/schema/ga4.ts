/**
 * Monitoreo GA4: vínculos de propiedad, métricas, líneas base, reglas e historial de alertas.
 */
import { sqliteTable, text, integer, real, primaryKey, index, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { organization } from './auth.js';
import { gtmProperties } from './properties.js';

/**
 * Monitoreo GA4 (Fase 7) — vinculación 1:1 entre
 * una propiedad GTM (`gtm_properties.alias`, ancla 8 del plan) y la
 * propiedad GA4 que recibe sus eventos. `propertyAlias` es la PK: refuerza a
 * nivel de esquema que un alias tiene, a lo sumo, un mapeo (nunca dos GA4
 * distintas para el mismo alias). `organizationId` denormalizado (mismo
 * criterio que `property_access`/`knowledge_events`) para que el cron de
 * recolección (Fase 2, sin sesión de usuario) pueda derivar el scope de ACL
 * sin joinear contra `gtm_properties` en cada corrida.
 *
 * `ga4PropertyId`/`measurementId`/`timezone` salen del discovery de
 * `ga4/client.ts` (`accountSummaries.list` + `properties.get` +
 * `properties.dataStreams.list`), nunca se escriben a mano. `isDefault`
 * queda reservado para cuando el discovery encuentre más de un data stream
 * elegible en la misma propiedad GA4 (Fase 1 no construye esa lógica
 * todavía, pero la columna ya existe para no migrar de nuevo).
 *
 * `state` — SOLO 3 valores (taxonomía de capas, sección 9.6 del plan; nunca
 * mezclar con la salud por evento de Fase 2, que vive aparte):
 * - `active`: el cross-check (ancla 8) encontró el tag GA4 Configuration
 *   (`gaawc`, o `gtag_config`) en el contenedor GTM y su `measurementId`
 *   coincide con el de esta fila.
 * - `warning`: el tag no coincide, no existe, o el G-XXX de esta fila es
 *   inaccesible para la Service Account de GA4 (no listable en `properties`)
 *   — nunca `disconnected` en este caso (D12 del plan).
 * - `disconnected`: falla de pipeline/conectividad (Fase 2 la asigna; Fase 1
 *   nunca escribe este valor).
 */
export const ga4PropertyMappings = sqliteTable(
  'ga4_property_mappings',
  {
    propertyAlias: text('property_alias')
      .primaryKey()
      .references(() => gtmProperties.alias, { onDelete: 'cascade' }),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    ga4PropertyId: text('ga4_property_id').notNull(),
    measurementId: text('measurement_id').notNull(),
    timezone: text('timezone').notNull(),
    isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(true),
    state: text('state', { enum: ['active', 'warning', 'disconnected'] }).notNull().default('warning'),
    // Fase 2 (ver ga4/collector.ts) — estado operativo del pipeline de
    // recolección, nunca del vínculo GTM↔GA4 (eso sigue siendo `state`
    // arriba, ancla 8). `lastCollectedAt` alimenta el detector de *stale*
    // (D5) junto con `consecutiveFailures`: solo con STALE_FAILED_RUNS corridas
    // fallidas seguidas y sin escritura fresca en > STALE_HOURS=24h el
    // collector marca `state='disconnected'`. `lastCensusAt` gatea el census call semanal
    // (G3/D6) y la revalidación periódica del cross-check (D12) para que no
    // corran en cada tick horario. `lastPropertyQuota` es la última
    // `PropertyQuota` que devolvió `runReport`/`runRealtimeReport` con
    // `returnPropertyQuota: true` (D2) — el pre-check de cuota (D8) la lee
    // acá en vez de pedir un request nuevo solo para chequear el presupuesto.
    lastCollectedAt: integer('last_collected_at', { mode: 'timestamp_ms' }),
    lastCensusAt: integer('last_census_at', { mode: 'timestamp_ms' }),
    lastPropertyQuota: text('last_property_quota', { mode: 'json' }),
    consecutiveFailures: integer('consecutive_failures').notNull().default(0),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [index('ga4_property_mappings_organization_id_idx').on(table.organizationId)]
);

/**
 * Monitoreo GA4, Fase 2 (recolección horaria, sección 5 y D1-D8) — una fila
 * por (propiedad, hora local, evento):
 * conteo real leído de `runReport` (`dimensions: ['dateHour','eventName']`).
 * `horaLocal` es el bucket `dateHour` de GA4 (`YYYYMMDDHH`) tal cual lo
 * interpreta el reporting time zone de la propiedad — el UTC se DERIVA en
 * cada query (vía `ga4_property_mappings.timezone`), nunca se almacena acá
 * (D1/9.6 del plan: una sola fuente de tz por propiedad, sin duplicarla).
 * PK compuesta idempotente: el collector hace `onConflictDoUpdate` fila por
 * fila, así una corrida que reprocesa una hora ya escrita (recuperando un
 * tick perdido, o releyendo el mismo día completo porque `dateRanges` de la
 * API solo tiene granularidad de día, nunca de hora) sobreescribe sin
 * duplicar. `dataState`/`samplingSpaceSize` vienen de
 * `response.metadata.samplingMetadatas[]` (D3): `exact` si esa hora no
 * apareció ahí, `approx`/`partial` si sí — nunca se alerta una desviación
 * chica sobre una fila muestreada. Retención documentada D365 (un año de
 * horas crudas alcanza para la baseline de `ga4_metrics_baselines`, que
 * solo mira las últimas K=3 semanas); la purga en sí queda para una
 * iteración futura si el volumen real lo justifica, no bloquea esta fase.
 */
export const ga4MetricsHourly = sqliteTable(
  'ga4_metrics_hourly',
  {
    propertyAlias: text('property_alias')
      .notNull()
      .references(() => gtmProperties.alias, { onDelete: 'cascade' }),
    horaLocal: text('hora_local').notNull(),
    eventName: text('event_name').notNull(),
    count: integer('count').notNull(),
    dataState: text('data_state', { enum: ['exact', 'approx', 'partial'] })
      .notNull()
      .default('exact'),
    samplingSpaceSize: integer('sampling_space_size'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.propertyAlias, table.horaLocal, table.eventName] }),
    index('ga4_metrics_hourly_alias_hora_idx').on(table.propertyAlias, table.horaLocal),
  ]
);

/**
 * Monitoreo GA4, Fase 2 — línea base derivada por (propiedad, evento,
 * día-de-semana, hora): mediana + MAD de las últimas K=3 semanas de
 * `ga4_metrics_hourly` (solo horas maduras), recalculada y SOBRESCRITA en
 * cada corrida del evaluador (nunca acumula historial propio — las horas
 * fuente ya viven con su propia retención en `ga4_metrics_hourly`). `n` es
 * la cantidad real de muestras usadas; el warm-up (D4) exige `n >= K` antes
 * de habilitar alertas de `caido` para esa combinación — con menos, el
 * evaluador reporta `sin_datos`, nunca `caido`.
 */
export const ga4MetricsBaselines = sqliteTable(
  'ga4_metrics_baselines',
  {
    propertyAlias: text('property_alias')
      .notNull()
      .references(() => gtmProperties.alias, { onDelete: 'cascade' }),
    eventName: text('event_name').notNull(),
    dayOfWeek: integer('day_of_week').notNull(),
    hour: integer('hour').notNull(),
    median: real('median').notNull(),
    mad: real('mad').notNull(),
    n: integer('n').notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [primaryKey({ columns: [table.propertyAlias, table.eventName, table.dayOfWeek, table.hour] })]
);

/**
 * Monitoreo GA4, Fase 4 (alertas operativas, sección 5 y D9/D11/D12). Una fila
 * OPCIONAL por alias — a diferencia de
 * `ga4_metrics_hourly`/`baselines`, esta tabla nunca la escribe el collector:
 * es configuración, se crea (a futuro, desde una pantalla o a mano) solo
 * cuando alguien quiere apartarse del comportamiento por defecto. Sin fila
 * para un alias, `ga4/alerts.ts` aplica el default embebido en código
 * (`minSeverity: 'attention'`, `cooldownHours: 6`, habilitada) — así las
 * alertas funcionan de entrada sin que el plan haya pedido todavía una
 * pantalla de administración para esta fase (no está en la tabla de la
 * Fase 4 del plan). Granularidad por alias completo, no por evento
 * individual (decisión de esta implementación: el plan menciona "por
 * alias/evento" pero no exige la granularidad por evento ahora — el
 * cooldown en `ga4_alert_history` sí es por evento, así que un evento
 * ruidoso no puede acaparar el cooldown de los demás de la misma
 * propiedad).
 */
export const ga4AlertRules = sqliteTable(
  'ga4_alert_rules',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    propertyAlias: text('property_alias')
      .notNull()
      .references(() => gtmProperties.alias, { onDelete: 'cascade' }),
    // Severidad MÍNIMA que dispara una alerta (9.6: critical > attention >
    // growth > normal) — 'attention' de default cubre caído+degradado;
    // 'growth' hay que pedirlo explícito (una subida no es necesariamente un
    // problema operativo, el plan enfatiza "alertas operativas" para
    // caídas/degradación).
    minSeverity: text('min_severity', { enum: ['critical', 'attention', 'growth'] })
      .notNull()
      .default('attention'),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    cooldownHours: integer('cooldown_hours').notNull().default(6),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    uniqueIndex('ga4_alert_rules_property_alias_uidx').on(table.propertyAlias),
    index('ga4_alert_rules_organization_id_idx').on(table.organizationId),
  ]
);

/**
 * Un-solo-envío por cooldown — mismo patrón atómico que `consumeElementPick`
 * (`browser/element-picks.ts`): el `WHERE` del `onConflictDoUpdate` exige
 * `last_sent_at` vencido, nunca un SELECT previo seguido de un UPDATE
 * separado (dos ticks del cron corriendo cerca uno del otro no pueden mandar
 * dos emails del mismo (regla, alias, evento) dentro de la ventana). `ruleId`
 * es el id real de `ga4_alert_rules` cuando existe una fila de config, o el
 * sentinel `default:<alias>` cuando se usa el default embebido — nunca una
 * FK real a `ga4_alert_rules` (esa tabla es opcional por diseño, ver arriba).
 */
export const ga4AlertHistory = sqliteTable(
  'ga4_alert_history',
  {
    ruleId: text('rule_id').notNull(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    propertyAlias: text('property_alias')
      .notNull()
      .references(() => gtmProperties.alias, { onDelete: 'cascade' }),
    eventName: text('event_name').notNull(),
    lastSentAt: integer('last_sent_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.ruleId, table.propertyAlias, table.eventName] })]
);

/**
 * Fase 6 — Métricas agregadas por propiedad por día. Call 2 del collector
 * extendido. Upsert idempotente por (propertyAlias, date). Sin
 * organization_id propia: scope derivado vía gtm_properties.organization_id.
 */
export const ga4MetricsPropertyDaily = sqliteTable(
  'ga4_metrics_property_daily',
  {
    propertyAlias: text('property_alias')
      .notNull()
      .references(() => gtmProperties.alias, { onDelete: 'cascade' }),
    date: text('date').notNull(), // YYYY-MM-DD
    activeUsers: integer('active_users').notNull().default(0),
    sessions: integer('sessions').notNull().default(0),
    totalRevenue: real('total_revenue').notNull().default(0),
    conversions: integer('conversions').notNull().default(0),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.propertyAlias, table.date] }),
    index('ga4_metrics_property_daily_alias_date_idx').on(table.propertyAlias, table.date),
  ]
);

/**
 * Fase 6 — Event counts por segmentación por hora. Call 3 del collector
 * extendido. Cardinalidad máxima: top-N(30) × horas_maduras(24) × device(3)
 * × platform(3) ≈ 6,480 filas por propiedad por corrida. Upsert idempotente
 * por PK compuesta. Country/source/medium/campaign se omiten en esta
 * iteración por costo de cardinalidad.
 */
export const ga4EventParamsHourly = sqliteTable(
  'ga4_event_params_hourly',
  {
    propertyAlias: text('property_alias')
      .notNull()
      .references(() => gtmProperties.alias, { onDelete: 'cascade' }),
    horaLocal: text('hora_local').notNull(),
    eventName: text('event_name').notNull(),
    deviceCategory: text('device_category').notNull(), // desktop / mobile / tablet
    platform: text('platform').notNull(), // web / android / ios
    count: integer('count').notNull().default(0),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.propertyAlias, table.horaLocal, table.eventName, table.deviceCategory, table.platform],
    }),
    index('ga4_event_params_hourly_alias_hora_idx').on(table.propertyAlias, table.horaLocal),
  ]
);
