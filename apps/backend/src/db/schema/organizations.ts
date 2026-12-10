/**
 * Organización y personas: acceso por propiedad, conexión de Google, bajas, modelo de IA y preferencias de aviso.
 */
import { sqliteTable, text, integer, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { user, account, organization } from './auth.js';
import { gtmProperties } from './properties.js';

export const userModelConfig = sqliteTable('user_model_config', {
  userId: text('user_id').primaryKey(),
  provider: text('provider', { enum: ['claude', 'gemini', 'openai', 'deepseek', 'openrouter', 'chatgpt'] }).notNull(),
  selectedModel: text('selected_model').notNull(),
  apiKeyEncrypted: text('api_key_encrypted').notNull(),
  connectedAt: integer('connected_at', { mode: 'timestamp' }).notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull(),
});

/**
 * Eliminación diferida de una organización (pedido explícito: "el eliminar
 * solo con la condición de que se elimine todo lo relacionado y un plazo
 * máximo de 90 días; solo se elimina al instante si fue creada por
 * casualidad y no tiene nada", ver src/auth/organization-deletion.ts). Tabla
 * propia y no una columna en `organization`: esa tabla es de Better Auth, se
 * regenera con `npx @better-auth/cli@latest generate` y no se edita a mano
 * (ver DATABASE.md) — mismo criterio y misma forma que `tag_placement_policies`
 * de arriba (PK = organization_id, ON DELETE CASCADE). Sin fila = no hay
 * eliminación pedida, que es el estado de la enorme mayoría de las
 * organizaciones.
 *
 * `requestedBy` es nullable con ON DELETE SET NULL a propósito: la
 * eliminación pertenece a la ORGANIZACIÓN, no a la persona que la pidió — si
 * esa cuenta se borra antes (ej. cron de cuentas sin confirmar,
 * src/auth/unverified-account-cleanup.ts) el plazo tiene que seguir
 * corriendo, no desaparecer con ella.
 */
export const organizationDeletionRequests = sqliteTable('organization_deletion_requests', {
  organizationId: text('organization_id')
    .primaryKey()
    .references(() => organization.id, { onDelete: 'cascade' }),
  requestedAt: integer('requested_at', { mode: 'timestamp_ms' }).notNull(),
  requestedBy: text('requested_by').references(() => user.id, { onDelete: 'set null' }),
});

/**
 * La conexión de Google de una ORGANIZACIÓN — la que otorga/revoca el
 * permiso de las dos Service Accounts sobre sus contenedores de GTM (ver
 * src/gtm/organization-google-connection.ts).
 *
 * **Reabre a propósito una decisión anterior** ("una sola cuenta general de
 * Google por usuario, nunca dos", ver DATABASE.md y el
 * comentario de src/gtm/google-account-replacement.ts): esa invariante ataba
 * la conexión a la PERSONA, con radio de impacto entre organizaciones —
 * reemplazar tu cuenta de Google para arreglar el acceso de una organización
 * desconectaba de paso las propiedades de todas las demás, y si esa persona
 * se iba de una organización, todas las que dependían de su cuenta quedaban
 * colgadas. Pedido explícito del usuario tras presentarle el trade-off:
 * independencia total, una conexión por organización, como se instalan las
 * Slack Apps / GitHub Apps (en el workspace, no en la persona). La
 * invariante no desaparece, se achica: **una sola conexión por
 * ORGANIZACIÓN, nunca dos** (eso es el PRIMARY KEY de acá).
 *
 * Misma forma y mismo criterio que `tag_placement_policies` /
 * `organization_deletion_requests` (PK = organization_id, ON DELETE CASCADE):
 * sin fila = la organización todavía no conectó Google.
 *
 * `accountId` apunta a una fila `account` de Better Auth a propósito, en vez
 * de guardar tokens acá: así el refresh de OAuth lo sigue haciendo Better
 * Auth (`auth.api.getAccessToken`), sin reimplementar storage ni rotación de
 * refresh_token. Esa fila puede tener `providerId='gtm-org-admin'` (Client
 * dedicado, ver src/auth/auth.ts) o `providerId='google'` (camino heredado,
 * filas del backfill) — a `getAccessToken` le da igual, resuelve por
 * `accountId`.
 *
 * `connectedByUserId` es NOT NULL con ON DELETE CASCADE, al REVÉS que
 * `organizationDeletionRequests.requestedBy` (que es SET NULL a propósito,
 * porque el plazo de eliminación debe sobrevivir a la persona). Acá no
 * puede: `auth.api.getAccessToken` exige un `userId` que sea DUEÑO de esa
 * fila `account` (resolveUserAccount filtra con `findAccounts(userId)`), así
 * que una fila sin usuario sería una conexión incapaz de emitir un token —
 * una mentira en la base. Además `account.userId` ya cascadea al borrar el
 * `user`, con lo cual la fila `account` desaparece igual. Se guarda para
 * auditoría/UI ("conectada por X"); el `userId` que va a `getAccessToken` se
 * lee SIEMPRE de la fila `account`, nunca de esta columna, para que no
 * puedan divergir.
 *
 * `googleAccountId` (control de duplicados, pedido explícito): el "sub" real
 * de Google (`account.accountId` de la fila de arriba), copiado a propósito
 * para poder ponerle un UNIQUE real — Better Auth puede crear una fila
 * `account` NUEVA para la MISMA persona al revincular (ver el comentario
 * largo de `findMostRecentAccountForProvider`, src/gtm/credentials.ts), así
 * que un UNIQUE sólo sobre `accountId` sería evadible: la misma identidad
 * real terminaría de dueña de 2 organizaciones con 2 filas `account`
 * distintas. Es un dato inmutable (el `sub` de una cuenta de Google no
 * cambia nunca) — se escribe una vez en el upsert, nunca se actualiza.
 */
export const organizationGoogleConnections = sqliteTable(
  'organization_google_connections',
  {
    organizationId: text('organization_id')
      .primaryKey()
      .references(() => organization.id, { onDelete: 'cascade' }),
    accountId: text('account_id')
      .notNull()
      .references(() => account.id, { onDelete: 'cascade' }),
    googleAccountId: text('google_account_id').notNull(),
    connectedByUserId: text('connected_by_user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    connectedAt: integer('connected_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (table) => [
    // Control de duplicados: una identidad real de Google no puede ser la
    // conexión de 2 organizaciones a la vez. Trade-off aceptado a propósito
    // (confirmado con el usuario): bloquea que una misma persona/agencia
    // administre 2+ organizaciones con la misma cuenta — si esa cuenta
    // pierde acceso, es mejor que rompa UNA organización y no varias en
    // cadena, que fue exactamente el problema que motivó este rediseño.
    uniqueIndex('organization_google_connections_google_account_uidx').on(table.googleAccountId),
    // Redundante en la teoría con el de arriba (misma fila ⇒ mismo sub), a
    // propósito: deja la relación 1:1 con `account` explícita en el esquema.
    uniqueIndex('organization_google_connections_account_uidx').on(table.accountId),
  ]
);

/**
 * M2 (multitenancy) — rol granular por propiedad, lo que Better Auth no
 * cubre de fábrica (sus roles de organización son a nivel organización
 * entera, no por-recurso — ver el plan de multitenancy y el issue
 * better-auth/better-auth#2955 sobre la limitación de Teams). Un usuario
 * puede tener rol distinto en cada propiedad de una misma organización.
 * `organizationId` queda guardado acá también (no solo derivable via
 * `gtm_properties.organizationId`) a propósito — es la capa 3 de la
 * defensa en profundidad del plan: cualquier query que liste accesos puede
 * filtrar directo por organización sin tener que joinear.
 */
export const propertyAccess = sqliteTable(
  'property_access',
  {
    id: text('id').primaryKey(),
    propertyAlias: text('property_alias')
      .notNull()
      .references(() => gtmProperties.alias),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id),
    userId: text('user_id')
      .notNull()
      .references(() => user.id),
    role: text('role', { enum: ['viewer', 'editor', 'approver', 'admin'] }).notNull(),
    createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
  },
  (table) => [uniqueIndex('property_access_property_user_uidx').on(table.propertyAlias, table.userId)]
);

export const notificationPreferences = sqliteTable('notification_preferences', {
  userId: text('user_id').primaryKey(),
  email: text('email').notNull(),
  // Segundo destinatario opcional (pedido explícito) — "también le llega a
  // este correo", no un fallback de verdad por rebote: mandar a los dos
  // siempre es lo simple, un fallback real necesitaría webhooks de entrega
  // de Resend que este proyecto no tiene (ver src/notifications/service.ts).
  secondaryEmail: text('secondary_email'),
  notifyApprovalReady: integer('notify_approval_ready', { mode: 'boolean' }).notNull().default(true),
  notifyPublished: integer('notify_published', { mode: 'boolean' }).notNull().default(true),
  // Monitoreo GA4, Fase 4 (D11) — default ON,
  // igual criterio que las dos columnas de arriba.
  notifyGa4Alerts: integer('notify_ga4_alerts', { mode: 'boolean' }).notNull().default(true),
  // Validación en vivo del Catálogo: aviso cuando un evento publicado deja de
  // funcionar (`src/catalog/validation/notify.ts`). Default ON, mismo criterio.
  notifyValidationFailures: integer('notify_validation_failures', { mode: 'boolean' }).notNull().default(true),
  // El aviso de rollback no es configurable (ver ARCHITECTURE.md 17.4) —
  // por eso no hay una columna notify_rollback: siempre se envía.
});
