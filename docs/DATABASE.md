# DATABASE.md

Modelo de datos completo: tablas, propósito y relaciones. Hay tres almacenes:

| Almacén | Dónde | Qué guarda |
|---|---|---|
| SQLite local | Backend local de cada persona (`GTM_AGENT_DATA_DIR/data.sqlite`, Drizzle ORM con better-sqlite3, modo WAL) | Propiedades, pendientes, aprobaciones, historial, Catálogo, Knowledge, Monitoreo GA4, configuración del modelo de IA |
| D1 de cada espacio | Worker del espacio, en la cuenta de Cloudflare de quien lo organiza (`apps/cloudflare`) | Integrantes, dispositivos, cuentas, invitaciones, datos compartidos, registros de aprobación del espacio, auditoría, historial de chat cifrado |
| D1 del directorio | Worker `gtm-agent-directory` (`apps/directory`) | En qué espacios está un correo, guardado solo como HMAC |

El schema local vive en `apps/backend/src/db/schema/*.ts` (por área: `auth`, `organizations`, `properties`, `pending`, `publishing`, `knowledge`, `ga4`, `container-roles`, `catalog-validation`), reexportado por `apps/backend/src/db/schema.ts`. Las migraciones están en `apps/backend/drizzle/` (`0055_property_sdk_origin.sql` es la última). Las fechas se guardan como enteros (`timestamp` o `timestamp_ms` de Drizzle) y los objetos como texto JSON; los tipos del DDL de abajo usan esa convención.

> **Web, pendiente de retiro.** `session`, `account`, `verification`, `invitation`, `organization_google_connections` y la columna `gtm_properties.granted_via_account_id` solo los usa el código web (Better Auth, Service Accounts), que sigue en el repositorio hasta su retiro (`ROADMAP.md`, «Paridad y retiro de la web»). No se documentan aquí.

## Diagrama de relaciones (ER)

```mermaid
erDiagram
    gtm_properties ||--o{ pending_items : "workspace activo"
    pending_items ||--o{ event_contracts : "emisor / receptor"
    gtm_properties ||--o{ agent_managed_entities : "entidades creadas"
    gtm_properties ||--o{ platform_consents : "conexiones de destino"
    gtm_properties ||--o{ published_events_catalog : "eventos publicados"
    published_events_catalog ||--o| catalog_event_validation_state : "validación en vivo"
    published_events_catalog ||--o{ catalog_event_validations : "historial de validación"
    gtm_properties ||--o{ publish_history : "versiones publicadas"
    gtm_properties ||--o{ approval_records : "aprobaciones humanas"
    gtm_properties ||--o{ rejections : "rechazos"
    gtm_properties ||--o{ element_picks : "selecciones visuales"
    gtm_properties ||--o| gtm_property_roles : "rol y alcance"
    gtm_properties ||--o{ gtm_property_relations : "tracking recibe de constructor"
    gtm_properties ||--o| ga4_property_mappings : "Monitoreo GA4 (1:1)"
    organization ||--o{ gtm_properties : "dueña de"
    organization ||--o| tag_placement_policies : "política de ubicación"
    organization ||--o{ knowledge_events : "Knowledge"
    organization ||--o{ member : "integrantes"
    user ||--o{ member : "pertenece a"
    user ||--o{ property_access : "rol por propiedad"
    gtm_properties ||--o{ property_access : "quién puede tocarla"
    user ||--o| user_model_config : "modelo de IA"
    user ||--o| notification_preferences : "avisos"

    organization {
        text id PK
        text name
        text slug
    }
    member {
        text id PK
        text organization_id FK
        text user_id FK
        text role "owner | admin | member"
    }
    user {
        text id PK
        text email
    }
    property_access {
        text id PK
        text property_alias FK
        text organization_id FK
        text user_id FK
        text role "viewer | editor | approver | admin"
    }
    gtm_properties {
        text alias PK
        text account_id
        text container_id
        text credentials_ref
        text active_workspace_id
        text organization_id FK
        text base_url
        text sdk_origin
        text tagging_styles
    }
    pending_items {
        text id PK
        text property_alias
        text workspace_id
        text entity_id
        text qa_status
        text qa_spec "JSON"
    }
    approval_records {
        text id PK
        text property_alias
        text action
        text container_version_id
        integer used_at
    }
    published_events_catalog {
        text id PK
        text property_alias
        text event_name
        text status
        text container_version_id
        text config_fingerprint
    }
    publish_history {
        text id PK
        text property_alias
        text container_version_id
        integer is_rollback
        integer deleted_at
    }
```

## Tablas del SQLite local

### Identidad local: `user`, `organization`, `member`

El backend local mapea el token de escritorio a un usuario por correo (`lib/desktop-auth.ts`). Si no existe, crea `user` (con `email_verified` en verdadero), sus `notification_preferences`, una organización personal («Mi organización», slug `personal-<id>`) con la persona como `owner` en `member`, y siembra Knowledge en esa organización. La interfaz elige la organización con la cabecera `x-gtm-agent-organization`, que se verifica contra `member`. La identidad real y la membresía del espacio viven en su D1; estas tablas solo sostienen el RBAC local (`lib/authorize.ts`).

```sql
CREATE TABLE organization (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  logo TEXT,
  created_at INTEGER NOT NULL,
  metadata TEXT
);

CREATE TABLE member (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organization(id),
  user_id TEXT NOT NULL REFERENCES user(id),
  role TEXT NOT NULL DEFAULT 'member'  -- 'owner' | 'admin' | 'member': solo administración de la organización
);
```

`member.role` gobierna la administración de la organización (`requireOrgAdmin`: Knowledge, política de ubicación, alta y desconexión de propiedades). Lo que alguien puede hacer con GTM lo decide `property_access.role`.

### `property_access`: rol por propiedad

```sql
CREATE TABLE property_access (
  id TEXT PRIMARY KEY,
  property_alias TEXT NOT NULL REFERENCES gtm_properties(alias),
  organization_id TEXT NOT NULL REFERENCES organization(id),
  user_id TEXT NOT NULL REFERENCES user(id),
  role TEXT NOT NULL,  -- 'viewer' | 'editor' | 'approver' | 'admin'
  created_at INTEGER NOT NULL,
  UNIQUE (property_alias, user_id)
);
```

Una persona puede tener un rol distinto en cada propiedad. `organization_id` está denormalizado a propósito: toda consulta que liste accesos filtra por organización sin join, así un error de join nunca es la única barrera entre organizaciones (`access/property-access.ts`). La verificación por ruta (`viewer`+, `editor`+, `approver`+, `admin`) está en `lib/authorize.ts`.

Ni `gtm_properties.organization_id` ni `property_access.organization_id` tienen `ON DELETE CASCADE`, para que borrar una organización nunca borre propiedades como efecto secundario. Sacar a alguien de una organización borra su `property_access` en ella; borrar la organización borra su `property_access` y desvincula sus propiedades.

### `organization_deletion_requests`: eliminación diferida de una organización

```sql
CREATE TABLE organization_deletion_requests (
  organization_id TEXT PRIMARY KEY REFERENCES organization(id) ON DELETE CASCADE,
  requested_at INTEGER NOT NULL,
  requested_by TEXT REFERENCES user(id) ON DELETE SET NULL
);
```

Una organización sin propiedades se borra al instante. Con propiedades, pedir la eliminación las desconecta y anota la fila; la limpieza de propiedades desconectadas (90 días) las borra y la organización se borra cuando queda en cero (`auth/organization-deletion.ts`, tarea diaria de `jobs/desktop-jobs.ts`). Sin fila no hay eliminación pedida. Cancelar borra la fila; las propiedades desconectadas se reconectan una por una. `requested_by` usa `ON DELETE SET NULL` porque el plazo pertenece a la organización.

### `gtm_properties`: propiedades (contenedores) conectadas

```sql
CREATE TABLE gtm_properties (
  alias TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  container_id TEXT NOT NULL,          -- id interno de GTM
  credentials_ref TEXT NOT NULL,       -- 'stape' en escritorio
  active_workspace_id TEXT,
  qa_environment_id TEXT,              -- auditoría: environment `latest` resuelto en vivo por bindQaEnvironment; la resolución nunca lee esta columna
  qa_notified_signature TEXT,          -- ids ordenados de los items del último lote de QA ya avisado; evita repetir el aviso «listo para aprobar»
  organization_id TEXT REFERENCES organization(id),
  disconnected_at INTEGER,             -- NULL = activa. Desconectar es reversible; a los 90 días la tarea diaria borra en cascada (gtm/property-cleanup.ts)
  container_public_id TEXT,            -- `GTM-XXXXXXX`, resuelto al registrar o reconectar, para mostrarlo sin llamar a GTM
  base_url TEXT,                       -- dominio del sitio; obligatorio al conectar; valor por defecto de las tools de navegador
  description TEXT,                    -- contexto libre del sitio para Knowledge; opcional
  tracking_sdk_tag_id TEXT,            -- tagId del tag del SDK, guardado al primer publish exitoso
  sdk_origin TEXT,                     -- origen del Worker del espacio que sirve el SDK; solo lo escribe la atestación de Electron (SECURITY.md §29); NULL = sin espacio
  tagging_styles TEXT NOT NULL DEFAULT '["sdk"]',  -- JSON: ["sdk"], ["native"] o ["sdk","native"]; nunca vacío

  UNIQUE (account_id, container_id) WHERE disconnected_at IS NULL,
  INDEX (organization_id)
);
```

- `base_url` y `description` se editan con `POST /api/properties/:alias/base-url` y `/description` (rol `editor`+). `ai/chat-system-prompt.ts` (`buildSystemPrompt`) los inyecta: `base_url` es el valor por defecto de las tools de navegador, nunca una restricción.
- `tracking_sdk_tag_id`: el SDK cuenta como instalado si ese tag está en la última versión publicada del contenedor, aunque el workspace aislado del SDK ya no exista (GTM lo borra al crear la versión).
- `tagging_styles` (`ARCHITECTURE.md` 7.13): el estilo se elige por evento. Solo con `sdk` y rol de constructor confirmado se instala el SDK (`needsTrackingSdk`). Se elige al agregar el contenedor y se edita con `POST /api/properties/:alias/tagging-styles` (`editor`+).
- El `UNIQUE` parcial evita conectar dos veces el mismo contenedor; una fila desconectada del mismo contenedor se conserva y el alta la reactiva con su alias. `findPropertyByGtmLocation()` (`gtm/property-registry.ts`) da el mensaje amigable antes de chocar contra la restricción.

`pending_items`, `event_contracts` (ambos lados), `rejections`, `publish_history` y `published_events_catalog` tienen índice por propiedad. `approval_records` no lo necesita: sus consultas siempre incluyen `id`.

### `pending_items`: items acumulados en el workspace activo, con estado de QA

```sql
CREATE TABLE pending_items (
  id TEXT PRIMARY KEY,
  property_alias TEXT,                 -- gtm_register_pending_item lo completa siempre
  workspace_id TEXT NOT NULL,
  entity_type TEXT NOT NULL,           -- 'tag' (solo los tags tienen pending items)
  entity_id TEXT NOT NULL,
  entity_name TEXT NOT NULL,
  requested_at INTEGER NOT NULL,
  qa_status TEXT NOT NULL DEFAULT 'pending',  -- pending | approved | in_review | paused | manual_required
  qa_spec TEXT,                        -- JSON: QASpec de API.md (gtm_register_pending_item), con taggingStyle; sin él = sdk
  last_qa_result TEXT,                 -- JSON
  rejected_at INTEGER,                 -- marca «Rechazado»; la limpia run-qa al volver a encolar
  rejected_note TEXT,
  parameter_descriptions TEXT,         -- JSON {parámetro: descripción}, lo completa la IA al registrar
  reviewed_at INTEGER,                 -- última vez que qa_status pasó a 'approved'
  manual_preview_result TEXT,          -- JSON, siempre NULL: el QA manual corre en el navegador de la persona
  manual_preview_at INTEGER,
  manual_preview_by TEXT,              -- correo de quien abrió el QA manual
  manual_approval_note TEXT,           -- obligatoria en la API
  manual_approved_by TEXT,
  manual_approved_at INTEGER,
  discovery_screenshot TEXT            -- JSON { screenshot, capturedAt, source: 'automatic' | 'manual' }, foto al descubrir el elemento, nunca de QA
);
```

- **Solo tags.** Triggers y variables no tienen QA propio: `gtm_register_pending_item` resuelve los tags dueños de una entidad compartida (`resolveContextHeadIds`, `gtm/tag-context.ts`) y registra un item por tag. `run-qa` filtra `entity_type = 'tag'`.
- **«Rechazado» no es un valor de `qa_status`.** Es la marca `rejected_at`/`rejected_note`, que `POST /api/properties/:alias/reject` pone a todos los items del workspace rechazado y que `run-qa` limpia al volver a encolarlos.
- **`manual_required`**: la automatización chocó con un bloqueo externo (CAPTCHA, detección de bots) y no pudo determinar el resultado (`qa/failure-classifier.ts`, `ARCHITECTURE.md` 7.9). Distinto de `in_review` (error de configuración real). `run-qa` lo incluye entre los elegibles.
- **QA manual** (`manual_preview_*`): registro de quién y cuándo abrió el enlace de QA manual. `recordManualPreviewResult` nunca toca `qa_status`; `last_qa_result` sigue siendo el resultado de la automatización.
- **Aprobación manual** (`manual_approval_*`): la vía para sacar un item de `manual_required` cuando el bloqueo es persistente. `approveManually` (`gtm/pending-items.ts`) pone `qa_status = 'approved'` y `reviewed_at`. Sin esto, el tag quedaría pausado al publicar (`approval/publish-split.ts` solo deja pasar `approved`).
- **`discovery_screenshot`** se escribe una vez al crear la fila (`gtm/discovery-screenshot.ts`) y nunca se actualiza. `listPendingItemsForWorkspace` lo excluye del listado; solo el detalle de un item (`GET .../qa-result`) lo trae.
- **`parameter_descriptions`**: el ciclo de QA es mecánico y no pasa por un modelo. `catalog/reconcile.ts` las fusiona en `published_events_catalog.parameters[].description` al publicar, sin pisar una descripción existente.

### `event_contracts`: contrato de evento entre dos propiedades

```sql
CREATE TABLE event_contracts (
  id TEXT PRIMARY KEY,
  event_name TEXT NOT NULL,
  emitter_property TEXT NOT NULL,
  emitter_item_id TEXT REFERENCES pending_items(id),
  receiver_property TEXT NOT NULL,
  receiver_item_id TEXT REFERENCES pending_items(id),
  parameters_schema TEXT NOT NULL,     -- JSON
  mechanism TEXT NOT NULL              -- 'dataLayer' | 'postMessage' | 'server_side'
);
```

Lo confirma una persona (`POST /api/event-contracts`); el modelo solo lo propone en el chat (`ARCHITECTURE.md` 12.2).

### `tag_placement_policies` y `tag_placement_policy_pairs`: política de ubicación de tags

```sql
CREATE TABLE tag_placement_policies (
  organization_id TEXT PRIMARY KEY REFERENCES organization(id) ON DELETE CASCADE,
  mode TEXT NOT NULL DEFAULT 'independent',  -- 'independent' | 'split_by_type'
  updated_at INTEGER NOT NULL
);

CREATE TABLE tag_placement_policy_pairs (
  organization_id TEXT NOT NULL REFERENCES tag_placement_policies(organization_id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  custom_html_property TEXT REFERENCES gtm_properties(alias),
  listener_property TEXT REFERENCES gtm_properties(alias),
  PRIMARY KEY (organization_id, position)
);
CREATE INDEX tag_placement_policy_pairs_html_prop_idx ON tag_placement_policy_pairs (custom_html_property);
CREATE INDEX tag_placement_policy_pairs_listener_prop_idx ON tag_placement_policy_pairs (listener_property);
```

Una fila por organización; sin fila, `getTagPlacementPolicy()` devuelve `{ mode: 'independent', pairs: [] }`. Cada par asigna qué propiedad recibe los tags Custom HTML y cuál las plantillas y triggers; `position` conserva el orden de la interfaz y del system prompt. La validación (propiedades distintas, sin alias repetidos entre pares, sin pares repetidos) está en `setTagPlacementPolicy()` (`gtm/tag-placement-policy.ts`). La fuente de verdad son los roles de contenedor: guardar un par confirma los roles (`syncPairsIntoContainerRoles`).

### `gtm_property_roles`: rol y alcance de cada contenedor (`ARCHITECTURE.md` 12.5)

```sql
CREATE TABLE gtm_property_roles (
  property_alias TEXT PRIMARY KEY REFERENCES gtm_properties(alias) ON DELETE CASCADE,
  builder INTEGER NOT NULL DEFAULT false,      -- roles no exclusivos: constructor,
  tracking INTEGER NOT NULL DEFAULT false,     -- distribuidor, los dos o ninguno (no gestionada)
  scope_type TEXT NOT NULL DEFAULT 'domain',   -- 'domain' | 'subdomain' | 'routes'
  scope_host TEXT,                             -- host sin protocolo, minúsculas, sin www.; con subdomain admite '*.sitio.com'
  scope_routes TEXT NOT NULL DEFAULT '[]',     -- JSON: ['/checkout', '/cuenta/*']
  role_confirmed_at INTEGER,                   -- la detección nunca escribe aquí
  confirmed_by TEXT,
  updated_at INTEGER NOT NULL
);
```

Sin fila o sin `role_confirmed_at`, la propiedad no está confirmada y el SDK no se instala. Validación (alcance, relaciones, a lo sumo un constructor por ruta) en `setContainerRole()` (`gtm/container-roles.ts`). Renombrar un alias repunta la fila (`property-rename.ts`); borrar la propiedad la borra en cascada.

### `gtm_property_relations`: de qué constructores recibe cada contenedor distribuidor

```sql
CREATE TABLE gtm_property_relations (
  tracking_alias TEXT NOT NULL REFERENCES gtm_properties(alias) ON DELETE CASCADE,
  builder_alias TEXT NOT NULL REFERENCES gtm_properties(alias) ON DELETE CASCADE,
  PRIMARY KEY (tracking_alias, builder_alias)
);
CREATE INDEX gtm_property_relations_builder_idx ON gtm_property_relations (builder_alias);
```

Solo una propiedad con rol distribuidor tiene relaciones, y solo hacia constructores confirmados (puede ser ella misma si también es constructor). Si un constructor pierde ese rol, sus relaciones se borran.

### `knowledge_events`, `knowledge_parameters`, `knowledge_event_parameters`: Knowledge

```sql
CREATE TABLE knowledge_events (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL,           -- cuándo usarlo
  protection_level TEXT NOT NULL DEFAULT 'custom',  -- 'ecommerce' | 'standard' | 'custom'
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX knowledge_events_organization_id_idx ON knowledge_events (organization_id);

CREATE TABLE knowledge_parameters (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  type TEXT,                           -- 'text' | 'number' | 'currency' | 'date' | 'product_list', opcional
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX knowledge_parameters_organization_id_idx ON knowledge_parameters (organization_id);

CREATE TABLE knowledge_event_parameters (
  organization_id TEXT NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL REFERENCES knowledge_events(id) ON DELETE CASCADE,
  parameter_id TEXT NOT NULL REFERENCES knowledge_parameters(id) ON DELETE CASCADE,
  is_optional INTEGER NOT NULL DEFAULT FALSE,  -- del par evento-parámetro
  PRIMARY KEY (event_id, parameter_id)
);
CREATE INDEX knowledge_event_parameters_organization_id_idx ON knowledge_event_parameters (organization_id);
CREATE INDEX knowledge_event_parameters_parameter_id_idx ON knowledge_event_parameters (parameter_id);
```

- Vocabulario global de la organización, independiente de `event_contracts` y del Catálogo (que registran lo publicado): Knowledge es guía para eventos que todavía no existen. Se edita solo desde la interfaz (`/api/organizations/active/knowledge/...`, escritura con `requireOrgAdmin`); no existe ninguna tool que escriba aquí. `buildSystemPrompt` lo inyecta junto con `gtm_properties.description`.
- Tope exacto al tamaño de la siembra (`gtm/knowledge.ts`: `MAX_KNOWLEDGE_EVENTS = 55`, `MAX_KNOWLEDGE_PARAMETERS = 32`; `gtm/knowledge-seed.ts`): para agregar algo hay que borrar antes un elemento `custom`.
- `protection_level`: `ecommerce` (15 eventos de comercio electrónico de GA4) no se edita ni se borra; `standard` (13 eventos estándar de GA4) se edita pero no se borra; `custom` (el resto de la siembra y todo lo creado después) se edita y se borra. Lo aplican `updateKnowledgeEvent`, `deleteKnowledgeEvent`, `addEventParameter` y `removeEventParameter`.
- `is_optional` es del par (por ejemplo, `value` es opcional en `generate_lead` y obligatorio en `purchase`). Se edita con `setEventParameterOptional`, salvo en eventos `ecommerce`. Define dos cosas: la marca «(opcional)» en el prompt (`formatKnowledgeParameterLine`) y la protección de un parámetro: `isProtectedForEcommerce` lo deja de solo lectura completa si es obligatorio en al menos un evento `ecommerce`.
- `type` describe cómo espera el dato la plataforma, en lenguaje de negocio, no un tipo de programación. La etiqueta en español está en `lib/knowledge-parameter-type.ts` (frontend) y en `ai/chat-system-prompt.ts`.
- `organization_id` está denormalizado en `knowledge_event_parameters` para filtrar por organización dentro del `WHERE`. Borrar un evento o un parámetro limpia sus asociaciones por cascada.

### `ga4_property_mappings`: Monitoreo GA4, vínculo 1:1 con la propiedad GTM

```sql
CREATE TABLE ga4_property_mappings (
  property_alias TEXT PRIMARY KEY REFERENCES gtm_properties(alias) ON DELETE CASCADE,
  organization_id TEXT NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  ga4_property_id TEXT NOT NULL,       -- id numérico, sin el prefijo "properties/"
  measurement_id TEXT NOT NULL,        -- G-XXXX del flujo web
  timezone TEXT NOT NULL,              -- zona horaria de informes de la propiedad
  is_default INTEGER NOT NULL DEFAULT TRUE,  -- reservado
  state TEXT NOT NULL DEFAULT 'warning',     -- 'active' | 'warning' | 'disconnected'
  last_collected_at INTEGER,           -- última recolección horaria exitosa
  last_census_at INTEGER,              -- último censo semanal y revalidación
  last_property_quota TEXT,            -- JSON: última PropertyQuota de runReport
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX ga4_property_mappings_organization_id_idx ON ga4_property_mappings (organization_id);
```

- `property_alias` como PK asegura el vínculo 1:1. `organization_id` está denormalizado para que la recolección, sin sesión, derive el alcance sin join.
- `ga4_property_id` y `timezone` salen de GA4, nunca se escriben a mano. Stape no lista flujos de datos: `measurement_id` se toma de la configuración de Google en GTM o lo indica la persona, y se avisa si no se puede comprobar.
- `state` es el estado del vínculo GTM y GA4, independiente de la salud por evento:
  - `active`: el tag de configuración de GA4 (`gaawc`, o un Google tag `gtag_config`) del workspace activo usa este `measurement_id` (`ga4/property-mapping.ts`).
  - `warning`: no coincide, el tag no existe, falló la lectura de GTM o la propiedad GA4 dejó de ser accesible. Nunca bloquea el alta o la edición.
  - `disconnected`: falla sostenida de la recolección, solo tras 24 corridas fallidas seguidas (`consecutive_failures`) y más de 24 horas sin éxito. Tener la app cerrada no cuenta como falla.
- CRUD por alias con rol `editor`+ (`ga4/property-mapping.ts`, `ga4/routes.ts`). `revalidateGa4PropertyMapping` repite solo la comprobación contra GTM.
- `last_census_at` limita el censo a una vez cada `CENSUS_INTERVAL_DAYS = 7`. `last_property_quota` alimenta el chequeo de cuota (`hasQuotaBudget`) sin pedir nada nuevo a GA4.

### `ga4_metrics_hourly`: recolección horaria

```sql
CREATE TABLE ga4_metrics_hourly (
  property_alias TEXT NOT NULL REFERENCES gtm_properties(alias) ON DELETE CASCADE,
  hora_local TEXT NOT NULL,            -- dateHour de GA4 ("YYYYMMDDHH") en la zona de la propiedad
  event_name TEXT NOT NULL,
  count INTEGER NOT NULL,
  data_state TEXT NOT NULL DEFAULT 'exact',  -- 'exact' | 'approx' | 'partial' (samplingMetadatas)
  sampling_space_size INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (property_alias, hora_local, event_name)
);
CREATE INDEX ga4_metrics_hourly_alias_hora_idx ON ga4_metrics_hourly (property_alias, hora_local);
```

Una fila por propiedad, hora local y evento (`runReport` con `dateHour` y `eventName`). El UTC se deriva en cada consulta con `ga4_property_mappings.timezone`. La PK hace idempotente la escritura: reprocesar una hora la sobrescribe. Toda combinación esperada que GA4 no devolvió se guarda con `count = 0` (GA4 no envía filas vacías). Retención prevista: 365 días.

### `ga4_metrics_baselines`: línea base de mediana y MAD

```sql
CREATE TABLE ga4_metrics_baselines (
  property_alias TEXT NOT NULL REFERENCES gtm_properties(alias) ON DELETE CASCADE,
  event_name TEXT NOT NULL,
  day_of_week INTEGER NOT NULL,        -- 0 = domingo .. 6 = sábado
  hour INTEGER NOT NULL,               -- 0-23
  median REAL NOT NULL,
  mad REAL NOT NULL,
  n INTEGER NOT NULL,                  -- muestras usadas
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (property_alias, event_name, day_of_week, hour)
);
```

Mediana y MAD de las últimas `BASELINE_WEEKS = 3` semanas maduras, recalculadas y sobrescritas en cada corrida del evaluador (`ga4/evaluator.ts`, `recalculateBaselines`). Con `n < BASELINE_WEEKS` o sin fila, el evaluador reporta `sin_datos`, nunca `caido`.

### `ga4_alert_rules`: configuración de alertas por propiedad

```sql
CREATE TABLE ga4_alert_rules (
  id TEXT PRIMARY KEY,
  organization_id TEXT NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  property_alias TEXT NOT NULL REFERENCES gtm_properties(alias) ON DELETE CASCADE,
  min_severity TEXT NOT NULL DEFAULT 'attention',  -- 'critical' | 'attention' | 'growth'
  enabled INTEGER NOT NULL DEFAULT TRUE,
  cooldown_hours INTEGER NOT NULL DEFAULT 6,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
```

Opcional: sin fila se usa el valor por defecto del código (6 h, `attention`) con el id `default:<alias>` (`ga4/alerts.ts`). `attention` cubre caído y degradado; `growth` se pide explícitamente.

### `ga4_alert_history`: un envío por cooldown

```sql
CREATE TABLE ga4_alert_history (
  rule_id TEXT NOT NULL,               -- id de ga4_alert_rules o 'default:<alias>', sin FK
  organization_id TEXT NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  property_alias TEXT NOT NULL REFERENCES gtm_properties(alias) ON DELETE CASCADE,
  event_name TEXT NOT NULL,
  last_sent_at INTEGER NOT NULL,
  PRIMARY KEY (rule_id, property_alias, event_name)
);
```

Cooldown por evento, atómico: el `WHERE` del `onConflictDoUpdate` exige `last_sent_at` vencido, sin un SELECT previo.

### `ga4_metrics_property_daily`: métricas de negocio por día

```sql
CREATE TABLE ga4_metrics_property_daily (
  property_alias TEXT NOT NULL REFERENCES gtm_properties(alias) ON DELETE CASCADE,
  date TEXT NOT NULL,                  -- YYYY-MM-DD
  active_users INTEGER NOT NULL DEFAULT 0,
  sessions INTEGER NOT NULL DEFAULT 0,
  total_revenue REAL NOT NULL DEFAULT 0,
  conversions INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (property_alias, date)
);
CREATE INDEX ga4_metrics_property_daily_alias_date_idx ON ga4_metrics_property_daily (property_alias, date);
```

Lectura de `activeUsers`, `sessions`, `totalRevenue` y `conversions` por `date`, con upsert idempotente. Una vez por propiedad y corrida horaria, solo con cuota suficiente (`hasExtendedQuotaBudget`).

### `ga4_event_params_hourly`: conteo de eventos por segmento y hora

```sql
CREATE TABLE ga4_event_params_hourly (
  property_alias TEXT NOT NULL REFERENCES gtm_properties(alias) ON DELETE CASCADE,
  hora_local TEXT NOT NULL,
  event_name TEXT NOT NULL,
  device_category TEXT NOT NULL,       -- desktop | mobile | tablet
  platform TEXT NOT NULL,              -- web | android | ios
  count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (property_alias, hora_local, event_name, device_category, platform)
);
CREATE INDEX ga4_event_params_hourly_alias_hora_idx ON ga4_event_params_hourly (property_alias, hora_local);
```

`eventCount` por `dateHour`, `eventName`, `deviceCategory` y `platform`, para los 30 eventos principales, con ceros para las combinaciones sin datos. Una vez por propiedad y corrida horaria, solo con cuota suficiente.

### `agent_managed_entities`: qué entidades creó o adoptó el agente

```sql
CREATE TABLE agent_managed_entities (
  gtm_entity_id TEXT NOT NULL,
  property_alias TEXT NOT NULL,
  entity_type TEXT NOT NULL,           -- 'tag' | 'trigger' | 'variable' | 'template'
  created_by_agent_at INTEGER NOT NULL,
  pause_reason TEXT,                   -- motivo de gtm_pause_tag; NULL si no está pausado
  PRIMARY KEY (gtm_entity_id, property_alias)
);
```

### `platform_consents`: conexiones de destino de una propiedad (`ARCHITECTURE.md` 12.8)

```sql
CREATE TABLE platform_consents (
  id TEXT PRIMARY KEY,                 -- identidad de la conexión (editar y revocar)
  property_alias TEXT NOT NULL,
  alias TEXT,                          -- nombre con el que se elige en el chat (hasta 10 caracteres)
  platform TEXT NOT NULL,              -- 'ga4' | 'google_ads' | 'floodlight' | 'meta' | 'tiktok' | 'bing' | 'clarity' | 'linkedin' | 'x_ads' | 'custom'
  platform_id TEXT,                    -- G-, AW-, DC-, píxel, UET, id de proyecto; NULL si aún no hay uno
  gallery_owner TEXT,                  -- plantilla oficial con la que se instaló
  gallery_repository TEXT,
  gallery_template_id TEXT,            -- id en la galería (define el type `cvt_<id>`); NULL en TikTok (base y eventos usan plantillas distintas)
  consented_by_user_id TEXT NOT NULL,
  consented_at INTEGER NOT NULL,
  revoked_at INTEGER,                  -- NULL = vigente; la fila revocada se conserva
  scope_type TEXT,                     -- NULL = todo el alcance del contenedor, o 'domain' | 'subdomain' | 'routes'
  scope_host TEXT,
  scope_routes TEXT NOT NULL DEFAULT '[]',
  UNIQUE (property_alias, platform, platform_id)
);
```

Control de seguridad del flujo de destinos (`SECURITY.md` §24): instalar una plantilla de la galería mete código de terceros en el contenedor, así que solo se permite con un consentimiento creado por una persona en el detalle de la propiedad (`POST /api/properties/:alias/platform-consents`, `editor`+). El chat solo elige conexiones existentes por alias. Se edita por id (`PATCH`) y se revoca (`DELETE`, solo marca `revoked_at`, no toca GTM). Lo escribe `gtm/platform-consents.ts` y lo verifica `assertPlatformConsent` en `gtm_ensure_template_installed`. Varias conexiones de la misma plataforma con IDs distintos conviven, cada una con su alcance.

### `published_events_catalog`: Catálogo de lo publicado

```sql
CREATE TABLE published_events_catalog (
  id TEXT PRIMARY KEY,
  property_alias TEXT NOT NULL,
  event_name TEXT NOT NULL,
  tag_name TEXT NOT NULL,
  tag_type TEXT,
  trigger_name TEXT NOT NULL,
  trigger_type TEXT,
  trigger_condition TEXT NOT NULL,
  trigger_condition_detail TEXT,
  parameters TEXT NOT NULL,            -- JSON [{ name, source, type, description? }]
  status TEXT NOT NULL,                -- 'active' | 'rolled_back'
  container_version_id TEXT NOT NULL,
  published_at INTEGER NOT NULL,
  approved_by TEXT NOT NULL,
  qa_evidence_url TEXT,                -- resultado del último QA aprobado
  config_fingerprint TEXT              -- huella de etiqueta y activador en la versión publicada
);
```

- Se llena solo como efecto de una publicación real (`catalog/reconcile.ts`, `reconcileAfterPublish`). La única edición manual es `parameters[].description`, con `PUT /api/properties/:alias/catalog/:id/parameters/:name` (`catalog/update-parameter-description.ts`): se puede agregar o corregir, nunca borrar. `gtm/parameter-mapper.ts` traduce el parámetro de GTM a esta forma.
- Solo pasan los aprobados (`ARCHITECTURE.md` 12.4): los tags pausados de la versión no crean ni actualizan filas. `qa_evidence_url` y las descripciones salen solo del último pending item aprobado de la entidad (`getMostRecentApprovedPendingItemForEntity`). Una fila `active` cuyo tag queda pausado en una publicación nueva pasa a `rolled_back`; nunca se borra.
- El tag del SDK de tracking se excluye por nombre (`TRACKING_SDK_TAG_NAME`), así que tampoco llega al Monitoreo ni al chat.

### Validación en vivo del Catálogo: `property_validation_settings`, `catalog_event_validation_state`, `catalog_event_validations`

Esquema en `db/schema/catalog-validation.ts`, lógica en `catalog/validation/`. Ninguna de estas tablas se escribe al publicar: las llena la validación en vivo («Volver a validar», la validación programada y la validación inmediata ante una caída en GA4), que abre el sitio publicado en el navegador de QA **sin llamar a GTM**.

```sql
-- Frecuencia por propiedad. Sin fila, 24 h.
CREATE TABLE property_validation_settings (
  property_alias TEXT PRIMARY KEY,
  frequency_hours INTEGER NOT NULL DEFAULT 24,   -- 1 | 6 | 12 | 24
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL
);

-- Estado vigente: una fila por evento del Catálogo.
CREATE TABLE catalog_event_validation_state (
  catalog_event_id TEXT PRIMARY KEY REFERENCES published_events_catalog(id) ON DELETE CASCADE,
  property_alias TEXT NOT NULL,
  frequency_hours INTEGER,              -- propia del evento; NULL = la de la propiedad
  last_attempt_at INTEGER,              -- último intento (decide el vencimiento)
  last_outcome TEXT,                    -- 'passed' | 'failed' (último resultado concluyente)
  last_validated_at INTEGER,
  last_result_id TEXT,
  failing_since INTEGER,                -- inicio de la racha de fallos
  failure_notified_at INTEGER,          -- aviso ya enviado en esta racha
  ga4_status TEXT,                      -- 'normal' | 'degradado' | 'caido' | 'sin_datos'
  ga4_status_at INTEGER,
  ga4_drop_detected_at INTEGER,         -- inicio de la caída vigente en GA4
  correction_started_at INTEGER,        -- «Corregir» abierto (estado «Pendiente»)
  correction_started_by TEXT,
  correction_baseline TEXT,             -- huella de etiqueta y activador al abrir la corrección
  queued_at INTEGER                     -- en la cola en memoria; se limpia al arrancar
);

-- Historial con evidencia; se conservan las últimas 50 por evento.
CREATE TABLE catalog_event_validations (
  id TEXT PRIMARY KEY,
  catalog_event_id TEXT NOT NULL REFERENCES published_events_catalog(id) ON DELETE CASCADE,
  property_alias TEXT NOT NULL,
  trigger TEXT NOT NULL,                -- 'manual' | 'scheduled' | 'ga4_drop'
  requested_by TEXT,                    -- NULL en las automáticas
  started_at INTEGER NOT NULL,
  finished_at INTEGER NOT NULL,
  outcome TEXT NOT NULL,                -- 'passed' | 'failed' | 'unavailable'
  reason TEXT NOT NULL,                 -- motivo en lenguaje simple
  checked_via TEXT,                     -- 'datalayer' | 'network' | 'both'
  evidence TEXT,                        -- JSON { pageUrl, observedEvents, platformHits, pageErrors, failedRequests, technicalDetail, blockedPlatformHits, blockedSiteRequests }
  possible_false_alarm INTEGER NOT NULL DEFAULT FALSE
);
```

Reglas:

- **Estado de una palabra** (`catalog/validation/status.ts`): `pendiente` si hay una corrección abierta (empezó después de la publicación vigente, o ya se publicó y falta validarla; vence a los 14 días); `fallido` si la última validación concluyente falló; si GA4 muestra una caída, manda el Monitoreo (`degradado` o `fallido`) salvo que una validación posterior a la caída haya pasado (entonces `activo` con `possibleFalseAlarm`); `activo` si la última validación pasó; si no, lo que diga GA4 o `inactivo`.
- La corrección cuenta como publicada solo si cambió `published_events_catalog.config_fingerprint` respecto de `correction_baseline` (`catalog/config-fingerprint.ts`). Otra publicación de la propiedad no la cierra.
- La validación no deja salir hits a las plataformas ni envíos con efectos al sitio (`browser/live-traffic-guard.ts`); lo detenido queda en `blockedPlatformHits` y `blockedSiteRequests`.
- `unavailable` (sitio caído, bloqueo de bots, evento sin prueba guardada o que dependía de un envío bloqueado) se guarda en el historial pero no cambia `last_outcome`.
- La prueba que se repite sale del `qa_spec` del pending item aprobado que enlaza `published_events_catalog.qa_evidence_url`. Un evento receptor de un contrato confirmado sin interacciones repite las del emisor.
- La vuelta programada usa `last_attempt_at`: tras días con la app cerrada, cada evento vencido se valida una sola vez.
- `property-cleanup.ts` borra `property_validation_settings` (las otras dos caen por cascada) y `property-rename.ts` actualiza `property_alias` en las tres.

### `publish_history`: versiones publicadas, incluidos los rollbacks

```sql
CREATE TABLE publish_history (
  id TEXT PRIMARY KEY,
  property_alias TEXT NOT NULL,
  container_version_id TEXT NOT NULL,
  published_at INTEGER NOT NULL,
  approved_by TEXT NOT NULL,
  is_rollback INTEGER NOT NULL DEFAULT FALSE,
  rolled_back_from_version_id TEXT,
  deleted_at INTEGER
);
```

Se llena solo como efecto de `gtm_publish_version()` y `gtm_rollback_to_version()` reales. La única escritura manual es `deleted_at` (botón «Borrar» del Historial): borrado con plazo de 30 días, cancelable, y luego la tarea diaria purga la fila (`rollback/publish-history-deletion.ts`). La fila vigente (la más reciente de la propiedad) nunca puede tener `deleted_at`; se verifica server-side en cada pedido.

### `rejections`: «Rechazar» del panel de aprobación

```sql
CREATE TABLE rejections (
  id TEXT PRIMARY KEY,
  property_alias TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  rejected_by TEXT NOT NULL,
  rejected_at INTEGER NOT NULL,
  note TEXT                            -- ajuste pedido, opcional
);
```

Separada de `approval_records` a propósito: un rechazo no autoriza ni revierte ninguna publicación, solo registra que alguien revisó el diff y pidió cambios.

### `approval_records`: registro de aprobación humana

```sql
CREATE TABLE approval_records (
  id TEXT PRIMARY KEY,
  property_alias TEXT NOT NULL,
  action TEXT NOT NULL,                -- 'publish' | 'rollback'
  container_version_id TEXT NOT NULL,  -- versión a publicar o versión objetivo del rollback
  approved_by TEXT NOT NULL,
  approved_at INTEGER NOT NULL,
  used_at INTEGER                      -- NULL hasta que se consume; de un solo uso
);
```

Pieza central de la regla de `SECURITY.md` §0: `gtm_publish_version` y `gtm_rollback_to_version` verifican y consumen `approvalRecordId` contra esta tabla, server-side, antes de ejecutar nada (`approval/store.ts`, `verifyAndConsumeApprovalRecord`). Vence a los 5 minutos desde `approved_at` (`SECURITY.md` §26).

Solo se crea desde rutas HTTP tras un clic humano autenticado, nunca desde el servidor MCP ni a partir de un parámetro del modelo:

- Panel de aprobación (`approval/routes.ts`) y rollback (`rollback/routes.ts`).
- Instalación del tag fijo del SDK de tracking (`installAndPublishTrackingSdk`): al conectar una propiedad (`gtm/onboarding-routes.ts`, `requireOrgAdmin`), al reconectarla (`POST .../reconnect`, `requireOrgAdmin`) y con «Verificar SDK» (`POST /api/properties/:alias/sdk-install`, `approver`+). Solo para ese tag y solo si el workspace no tiene otro cambio sin revisar (`isWorkspaceCleanExceptSdkInstall`, `gtm/tracking-sdk-install.ts`).

### `element_picks`: selección visual asistida

```sql
CREATE TABLE element_picks (
  id TEXT PRIMARY KEY,                 -- randomUUID(), el token del enlace «Abrir selector en el sitio»
  property_alias TEXT NOT NULL,
  base_url TEXT NOT NULL,
  trigger_type TEXT NOT NULL,          -- 'click' | 'view' | 'form-submit' | 'storage-change' | 'network' | 'postmessage'
  purpose TEXT NOT NULL,               -- 'discover' | 'validate'
  draft_event_config TEXT,             -- JSON, solo con purpose 'validate'
  status TEXT NOT NULL DEFAULT 'pending',  -- 'pending' | 'fulfilled'
  result TEXT,                         -- JSON capturado por el panel al confirmar
  screenshot TEXT,                     -- base64, solo con purpose 'discover'; nunca dentro de result
  requested_by TEXT NOT NULL,          -- userId de la sesión
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,         -- created_at + 10 min
  fulfilled_at INTEGER
);
CREATE INDEX element_picks_property_alias_idx ON element_picks (property_alias);
```

- La crea `browser_request_manual_pick` (`mcp/tools/browser.tools.ts`), solo cuando `browser_find_element` o Preview 1 devolvieron un bloqueo. `requested_by` lo sobrescribe siempre `restrictToolsToAccessibleProperties` (`ai/chat-tool-access.ts`) con el userId de la sesión.
- `status` y `expires_at` se verifican dentro del `WHERE` al consumir (`consumeElementPick`, `browser/element-picks.ts`), para que dos envíos del mismo token no lo consuman dos veces.
- `result` lo completa el panel del SDK en el sitio del cliente con `POST /api/element-picks/:id`, la única ruta sin sesión (el token es la autorización). `GET /api/element-picks/:id` (`viewer`+) es el polling del chat. En escritorio el panel envía al Worker del espacio (`gtm_agent_qa_picks` en D1) y el polling consume desde ahí con el mismo `consumeElementPick`.
- `screenshot` viaja aparte de `result` para no inflar el contexto del chat: `GET /api/element-picks/:id` nunca la devuelve y solo `gtm/discovery-screenshot.ts` la lee cuando el modelo pasa el `pickId` como `discoveryPickId`.
- Creación y resolución se registran en el log (`childLogger`); el uso se mide consultando la tabla (disparos por propiedad y propósito, completados contra vencidos, tiempo hasta completar).

### `notification_preferences`: avisos por correo

```sql
CREATE TABLE notification_preferences (
  user_id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  secondary_email TEXT,                -- opcional, recibe lo mismo que email
  notify_approval_ready INTEGER NOT NULL DEFAULT TRUE,
  notify_published INTEGER NOT NULL DEFAULT TRUE,
  notify_ga4_alerts INTEGER NOT NULL DEFAULT TRUE,
  notify_validation_failures INTEGER NOT NULL DEFAULT TRUE
  -- el aviso de rollback no es configurable: siempre se envía
);
```

El envío por correo es opcional (`notifications/`); los avisos dentro de la app no dependen de él.

### `user_model_config`: modelo de IA y API key cifrada

```sql
CREATE TABLE user_model_config (
  user_id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,              -- 'claude' | 'gemini' | 'openai' | 'deepseek' | 'openrouter' | 'chatgpt'
  selected_model TEXT NOT NULL,
  api_key_encrypted TEXT NOT NULL,     -- AES-256-GCM (lib/crypto.ts), nunca la key en claro
  connected_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
```

Cifrado a nivel de aplicación (`SECURITY.md` §15.4). La credencial de la suscripción de ChatGPT vive fuera de la base (`SECURITY.md` §27).

## Fuera del SQLite local

Archivos en `GTM_AGENT_DATA_DIR`, sin tablas:

| Ruta | Contenido |
|---|---|
| `stape/` | Acceso a Stape por persona, cifrado (`stape/store.ts`) |
| `chatgpt/` | Credencial de la suscripción de ChatGPT, cifrada |
| `jobs/queue.json` | Cola local de QA y marcas de las tareas periódicas (`jobs/local-scheduler.ts`) |
| `identity/` | Clave pública del token local (`session-public.jwk`) y avisos ya mostrados en este equipo (`seen-notices.json`) |

En la carpeta de datos de Electron, `space-updates.json` guarda por cuenta y espacio el modo de actualización automática y el último fallo.

## D1 de cada espacio

Migraciones en `apps/cloudflare/migrations/` (`0001` a `0010`), registradas por Wrangler en `d1_migrations`. Detalle de cada tabla en `apps/cloudflare/migrations/README.md`. Versión actual (`apps/cloudflare/src/release.json`): Worker 7, esquema 10. Solo se admiten migraciones aditivas (`SECURITY.md` §28).

| Tablas | Contenido |
|---|---|
| `space`, `members`, `devices`, `invitations`, `proof_replays` | Espacio, integrantes (`owner` o `member`, `can_publish`, activo o revocado), dispositivos con su clave pública y `authenticated_at`, invitaciones de un solo uso guardadas como hash, pruebas de firma ya usadas |
| `shared_documents`, `sync_changes`, `sync_operations` | Datos compartidos (`settings`, `pending-items`, `event-contracts`, `alerts`, `catalog`) con versión optimista, cursor de cambios y deduplicación de «Compartir cambios» |
| `approvals`, `audit_events` | Constancia del clic que aprueba una versión concreta (container, versión y `fingerprint`, con vencimiento y consumo único) y auditoría del espacio |
| `member_credentials`, `password_resets`, `login_attempts`, `login_failures`, `login_ip_failures`, `account_notices` | Cuentas: HMAC de la clave con `PASSWORD_PEPPER`, enlaces para restablecer, bloqueo por IP y por correo (IP y correo solo como HMAC), avisos `password_reset` y `reinvited` (90 días) |
| `member_keys`, `private_chats` | Historial de chat cifrado de punta a punta: clave envuelta por integrante y una fila cifrada por conversación (máximo 512 KiB) |
| `space_location` | Una fila: id de la cuenta de Cloudflare, nombre del Worker, nombre e id de la base. Sin secretos; solo la lee y escribe quien organiza |
| `gtm_agent_space_meta` | Una fila (`id = 1`): `marker` (`gtm-agent-space`), `space_id` (UUID aleatorio), `owner_email_hash` (SHA-256 de `gtm-agent-owner-v1:<space_id>:<correo>`, nunca expuesto), `name`, `worker_name`, `worker_url`, `worker_version`, `schema_version`, `state` (`creating`, `awaiting_setup`, `ready`), `step`, `created_at`, `updated_at`. La escribe la creación con `INSERT OR IGNORE`; el Worker solo la lee |
| `gtm_agent_sdk_install` | Una fila (`id = 1`): `version`, `source` (`bundled` o `release`), `manifest_sha256`, `installed_at`. La escribe el escritorio de quien organiza tras comprobar que el Worker sirve ese manifiesto; se informa en `GET /v1/version` |
| `gtm_agent_qa_keys` | Clave pública Ed25519 de firma de QA de cada equipo (`key_id` PK, `member_id`, `device_id`, `public_key`, `created_at`). La registra el escritorio con `PUT /v1/qa/keys`; hasta 10 por persona. Solo verifica mientras la persona sigue activa y el dispositivo no se retiró (`SECURITY.md` §30) |
| `gtm_agent_qa_picks` | Selección visual que envió el panel del SDK (`id` del enlace PK, `key_id` que lo firmó, `status` `pending` o `fulfilled`, `result` JSON de 64 KB como máximo, `screenshot` nullable de 1,9 MB como máximo, `created_at`, `expires_at`, `fulfilled_at`). Solo el primer envío; las vencidas se borran al escribir. La lee el backend local con `GET /qa/picks/:id` |
| `gtm_agent_update_lock` | No es una migración: la crea el actualizador del escritorio (`id = 1`, `holder`, `acquired_at`, `expires_at`, vence a los 30 minutos). El Worker la ignora |

Compatibilidad: durante la ventana de una versión, el escritorio también lee `relay_space_meta` (marca `relay-space`, hash con `relay-owner-v1`) y `relay_sdk_install` de un espacio v5. La migración `0009` copió sus filas a las tablas `gtm_agent_*`; las anteriores quedan sin uso hasta que ninguna app admitida las lea.

## D1 del directorio

Migraciones en `apps/directory/migrations/`: `entries` (`lookup` = HMAC del correo y de la clave del directorio con `DIRECTORY_PEPPER`, más el origen y el nombre de cada espacio), `attempts` (límite por IP y minuto), `lookup_failures` y `lookup_ip_failures` (mismo bloqueo por correo e IP que el inicio de sesión). Nunca guarda el correo ni la clave. Detalle en `apps/directory/README.md`.

## Reglas de integridad que no están en el DDL

- No se puede borrar una versión de GTM referenciada por el environment de QA de una propiedad (`ARCHITECTURE.md`, sección de `quick_preview`).
- `published_events_catalog.status = 'rolled_back'` nunca se borra: es la trazabilidad de un rollback.
- Los reintentos de QA son por `pending_items.id`, no por `workspace_id`: el límite de 3 intentos se cuenta por fila.
