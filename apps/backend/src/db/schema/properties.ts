/**
 * Propiedades de GTM, entidades que crea el agente y consentimientos de plataformas.
 */
import { sql } from 'drizzle-orm';
import { sqliteTable, text, integer, primaryKey, index, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { account, organization } from './auth.js';

export const gtmProperties = sqliteTable(
  'gtm_properties',
  {
    alias: text('alias').primaryKey(),
    accountId: text('account_id').notNull(),
    containerId: text('container_id').notNull(),
    credentialsRef: text('credentials_ref').notNull(),
    activeWorkspaceId: text('active_workspace_id'),
    qaEnvironmentId: text('qa_environment_id'),
    organizationId: text('organization_id').references(() => organization.id),
    // "Desconectar" (Ajustes → Google Tag Manager, pedido explícito: "así como
    // me permite agregar, debe permitirme eliminar") NUNCA borra la fila ni lo
    // relacionado (accesos, credenciales, historial de QA/aprobaciones) —
    // demasiadas tablas referencian el alias (pending_items, event_contracts,
    // agent_managed_entities, tag_placement_policies, property_access,
    // gtm_property_credentials) como para que un hard delete fuera seguro sin
    // perder auditoría. Null = activa (default); no-null = desconectada,
    // reversible desde la misma pantalla.
    disconnectedAt: integer('disconnected_at', { mode: 'timestamp_ms' }),
    // Con qué cuenta (fila `account`) se le otorgó permiso a las Service
    // Accounts sobre este contenedor — auditoría de con qué credencial se
    // otorgó cada propiedad, ya NO el mecanismo que decide con qué revocar
    // (eso es `organization_google_connections`, ver
    // src/gtm/organization-google-connection.ts). Se sigue completando en
    // cada alta/reconexión. Null para propiedades registradas antes de este
    // campo, o si la cuenta que la otorgó ya se borró. La FK no tiene
    // `ON DELETE SET NULL` real a nivel SQLite (la migración ALTER TABLE ADD
    // COLUMN no pudo agregarlo) — cualquier borrado de una fila `account`
    // referenciada acá tiene que nulear esta columna a mano primero.
    grantedViaAccountId: text('granted_via_account_id').references(() => account.id, { onDelete: 'set null' }),
    // `publicId` real del contenedor (`GTM-XXXXXXX`, el que usa la URL de
    // `gtm.js?id=...`) — NUNCA el `containerId` interno de arriba. Guardado en
    // el registro/reconexión (registerProperty, src/gtm/client.ts) para poder
    // mostrarlo en la UI sin una llamada en vivo a la API de GTM cada vez
    // (pedido explícito: mostrarlo al lado del alias en el selector del
    // sidebar). Null para propiedades registradas antes de este campo.
    containerPublicId: text('container_public_id'),
  /**
   * Firma del último lote de QA ya avisado ("listo para aprobar"): ids ordenados de
   * los items resueltos del workspace. Sirve para no reenviar el email cuando se
   * vuelve a correr QA sobre un workspace que ya estaba resuelto (auditoría
   * 2026-09-19) — el workspace rota en cada versión, así que el cursor va acá.
   */
  qaNotifiedSignature: text('qa_notified_signature'),
    // Dominio real del sitio donde vive esta propiedad (pedido explícito:
    // antes el chat tenía que preguntarlo o adivinarlo en cada tarea, ver
    // el comentario de `ssrf-guard.ts` que ya lamentaba no tener ningún
    // dominio guardado). Obligatorio al conectar una propiedad nueva
    // (`setupBodySchema`, `onboarding-routes.ts`) y editable después desde
    // el popup de detalles (`POST .../base-url`, `gtm/routes.ts`) — nullable
    // acá solo por compatibilidad con filas creadas antes de este campo. Es
    // el valor por DEFECTO que `buildSystemPrompt` (`ai/chat.ts`) le pasa al
    // modelo para `baseUrl`, nunca una restricción exclusiva: un contenedor
    // puede servir más de un dominio (staging, subdominios), así que el
    // usuario sigue pudiendo pisarlo con una URL distinta en un mensaje
    // puntual.
    baseUrl: text('base_url'),
    // Contexto libre sobre el sitio (qué tipo de web es, a qué se dedica) —
    // pedido explícito ("Knowledge"): es lo que le permite al modelo aplicar
    // el vocabulario GLOBAL de eventos/parámetros de la organización
    // (`knowledge_events`/`knowledge_parameters`, ver `gtm/knowledge.ts`) de
    // forma específica a CADA propiedad, sin necesitar un evento por-rubro
    // aparte. Editable desde el popup de detalles (`POST .../description`,
    // `gtm/routes.ts`), mismo patrón que `baseUrl` — nunca obligatorio.
    description: text('description'),
    // `tagId` real del tag del SDK de tracking, una vez publicado (ver
    // gtm/sdk-install-and-publish.ts) — hallazgo real, 2026-09-14: la API de
    // GTM borra el workspace de origen como efecto colateral de
    // `workspaces.create_version` (documentado en la propia librería
    // `googleapis`, no es un bug nuestro), así que el workspace aislado del
    // SDK (`getOrCreateSdkWorkspace`) deja de existir apenas se publica. El
    // estado "instalado" no puede depender entonces de que ese workspace
    // siga ahí — se guarda acá el tagId real, y "instalado" se resuelve
    // siempre contra la última versión publicada del contenedor (¿ese tagId
    // sigue vivo?), nunca contra la existencia del workspace. Null hasta el
    // primer publish exitoso.
    trackingSdkTagId: text('tracking_sdk_tag_id'),
    // Estilos de etiquetado que admite la propiedad (ver gtm/tagging-style.ts):
    // `sdk` (SDK de tracking + Custom HTML + evento `custom.track` en el
    // dataLayer) y/o `native` (la etiqueta de la plataforma disparada por los
    // activadores propios de GTM: clic, envío de formulario, visibilidad,
    // scroll, etc.). Puede tener los dos: el estilo se elige por evento. Nunca
    // vacío; las filas anteriores quedan en `["sdk"]`, que era el único estilo.
    taggingStyles: text('tagging_styles', { mode: 'json' })
      .$type<Array<'sdk' | 'native'>>()
      .notNull()
      .default(sql`'["sdk"]'`),
    // Origen del Worker del espacio que sirve el SDK de esta propiedad
    // (`https://<worker>.<cuenta>.workers.dev`, sin ruta). Cada espacio sirve el
    // SDK desde su propio Worker, en la cuenta de Cloudflare de quien lo
    // organiza: no hay un SDK central. Solo lo escribe `gtm/sdk-origin.ts` a
    // partir de la atestación que firma el proceso principal de Electron para
    // un espacio de la persona (nunca un texto del modelo ni del navegador).
    // Null = la propiedad todavía no tiene espacio asociado y no hay SDK que instalar.
    sdkOrigin: text('sdk_origin'),
  },
  (table) => [
    // Control de duplicados (pedido explícito, buenas prácticas de
    // multi-tenancy: un recurso externo real no puede quedar vinculado dos
    // veces sin que el esquema lo sepa) — a lo sumo una propiedad ACTIVA por
    // contenedor real de GTM. Parcial (`disconnectedAt IS NULL`), no global:
    // una fila desconectada del mismo contenedor es historia legítima (el
    // wizard la reactiva con su alias original en vez de crear una nueva,
    // ver findPropertyByGtmLocation en src/gtm/client.ts) hasta que el cron
    // de 90 días la borra de verdad — un unique global destruiría esa
    // historia. `findPropertyByGtmLocation` ya validaba esto en la
    // aplicación (con su propio comentario reconociendo el gap); este índice
    // es la red de seguridad real a nivel de esquema.
    uniqueIndex('gtm_properties_active_location_uidx')
      .on(table.accountId, table.containerId)
      .where(sql`${table.disconnectedAt} is null`),
    // Gap real cerrado en auditoría: sin índice, listAccessibleProperties()/
    // listDisconnectedPropertiesForOrg() (src/access/property-access.ts) —
    // el patrón de consulta más frecuente de toda la app, se corre en cada
    // carga del Panel de conexión — hacían table scan completo de
    // gtm_properties para filtrar por organización.
    index('gtm_properties_organization_id_idx').on(table.organizationId),
  ]
);

export const agentManagedEntities = sqliteTable(
  'agent_managed_entities',
  {
    gtmEntityId: text('gtm_entity_id').notNull(),
    propertyAlias: text('property_alias').notNull(),
    entityType: text('entity_type', { enum: ['tag', 'trigger', 'variable', 'template'] }).notNull(),
    createdByAgentAt: integer('created_by_agent_at', { mode: 'timestamp' }).notNull(),
    // Por qué el agente pausó este tag (`gtm_pause_tag`, REQUIREMENTS.md
    // "④": "indicación clara de qué queda pausado y por qué") — null si
    // nunca se pausó, o si se despausó (`gtm_unpause_tag` lo limpia). El
    // estado pausado/no pausado en sí vive en GTM (`Tag.paused`), esto es
    // solo el motivo, que GTM no tiene dónde guardar.
    pauseReason: text('pause_reason'),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.gtmEntityId, table.propertyAlias] }),
  })
);

/**
 * Consentimiento humano para usar una **plataforma de destino** en una
 * propiedad (ver SECURITY.md §24): es el acto que habilita instalar la
 * plantilla oficial de la galería (`templates.import_from_gallery` exige
 * `acknowledgePermissions: true`, que en el UI es el "Acepto los permisos" de
 * la plantilla — o sea, meter código de terceros en el contenedor).
 *
 * Se registra server-side desde la selección de la plataforma en el
 * formulario del chat (acción humana autenticada), nunca desde un parámetro
 * que el modelo de IA pueda fabricar — mismo principio que `approval_records`
 * con `gtm_publish_version`. Revocable (`revokedAt`): revocar no publica ni
 * borra tags, solo impide instalar/usar la plataforma de nuevo.
 *
 * `platformId` es el ID que se le pide al humano/DB (measurement `G-`, ads
 * `AW-`, floodlight `DC-`, pixel, UET, project id) — cuando el ID real todavía
 * no existe se guarda uno de ejemplo documentado, para poder verificar el
 * disparo (ver SECURITY.md §24).
 */
export const platformConsents = sqliteTable(
  'platform_consents',
  {
    id: text('id').primaryKey(),
    propertyAlias: text('property_alias').notNull(),
    platform: text('platform').notNull(),
    platformId: text('platform_id'),
    /**
     * Alias de la conexión, para identificarla en la UI y en el chat
     * (ej. "GA4 - Tienda Principal", "GA4 - Blog"). Pedido explícito del
     * usuario (propuesta "Partners", 2026-09-17): se configura una vez en el
     * detalle de la propiedad y después el chat solo la selecciona por alias.
     */
    alias: text('alias'),
    // Coordenadas de la plantilla oficial de la galería (sólo plataformas de
    // galería). Se guardan acá para no hardcodearlas en el código ni
    // adivinarlas: quedan pegadas al consentimiento con el que se instalaron.
      galleryOwner: text('gallery_owner'),
      galleryRepository: text('gallery_repository'),
      /**
       * Id de la plantilla EN LA GALERÍA (el que define el type del tag:
       * `cvt_<galleryTemplateId>`). Se guarda al instalar y es el primer
       * criterio de detección: `owner`/`repository` pueden cambiar si el autor
       * mueve el repositorio, este id GTM lo mantiene ("travels with the
       * template redirects", doc de `GalleryReference`). Si falta, se detecta
       * por owner+repository como antes.
       */
      galleryTemplateId: text('gallery_template_id'),
    consentedByUserId: text('consented_by_user_id').notNull(),
    consentedAt: integer('consented_at', { mode: 'timestamp' }).notNull(),
    revokedAt: integer('revoked_at', { mode: 'timestamp' }),
    /**
     * Dónde aplica esta conexión (mismo modelo que `gtm_property_roles`, ver
     * gtm/container-roles.ts): `null` = todo el alcance del contenedor que la
     * envía (`property_alias`); si no, dominio, subdominio o rutas. Un sitio puede
     * tener varios GA4, píxeles o proyectos de Clarity, cada uno para una parte.
     */
    scopeType: text('scope_type', { enum: ['domain', 'subdomain', 'routes'] }),
    scopeHost: text('scope_host'),
    scopeRoutes: text('scope_routes', { mode: 'json' }).$type<string[]>().notNull().default([]),
  },
  // Varias conexiones por plataforma (ej. 3 GA4 distintos): la identidad es
  // (propiedad, plataforma, ID de la plataforma), no sólo la plataforma.
  (table) => [
    uniqueIndex('platform_consents_property_platform_id_uidx').on(
      table.propertyAlias,
      table.platform,
      table.platformId
    ),
  ]
);
