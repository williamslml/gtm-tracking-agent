# API.md

Contrato de las herramientas MCP que expone el backend local y de las rutas HTTP, Worker y canales del escritorio que las rodean. Todo tool call del modelo de IA pasa por las herramientas de la sección 6: no hay otra vía de acceso a GTM.

## 6. Herramientas MCP: lista completa y final

Las herramientas reciben `propertyAlias`, el dato que usa el RBAC por propiedad (`lib/authorize.ts`, roles `viewer`, `editor`, `approver` y `admin` sobre `property_access`) para limitar qué puede tocar el modelo. Las acciones humanas y la configuración de la propiedad son rutas HTTP, nunca tools: el modelo no las invoca ni las ve como tool call. No existen, ni deben existir, `gtm_create_container`, `gtm_list_accounts`, `gtm_grant_permission`, `gtm_confirm_event_contract`, `gtm_connect_google_account`, tools `knowledge_*` ni tools `ga4_*`.

### Rutas HTTP relacionadas (no son tools)

**Alta y configuración de la propiedad** (`gtm/onboarding-routes.ts`, `gtm/routes.ts`):

- `GET /api/gtm-onboarding/accounts`, `GET /api/gtm-onboarding/accounts/:accountId/containers` y `POST /api/gtm-onboarding/setup` (`requireOrgAdmin`). Usan la conexión de Stape de la persona (sección 7). `setup` recibe `{ alias, accountId, containerId, baseUrl }`; `baseUrl` es obligatorio y se valida como URL (`z.string().url()`). Exige que la cuenta de Google vea el contenedor, guarda `credentialsRef: 'stape'`, rechaza quedarse con una propiedad de otra organización, acepta el encabezado `x-gtm-agent-space-attestation` (sección 10) e instala el SDK en segundo plano cuando corresponde.
- `POST /api/properties/:propertyAlias/disconnect`, `/reconnect` y `/rename` (`requireOrgAdmin`). Desconectar no retira permisos en GTM; reconectar solo comprueba el acceso.
- `POST /api/properties/:propertyAlias/base-url`, body `{ baseUrl }`, y `POST /api/properties/:propertyAlias/description`, body `{ description }` (opcional, solo validación de longitud). Rol `editor`+. `ai/chat-system-prompt.ts` (`buildSystemPrompt`) usa `baseUrl` como valor por defecto de las tools de navegador y `description` como contexto para Knowledge.
- `GET /api/properties/:propertyAlias/sdk-install` (`viewer`+, solo lectura, `getTrackingSdkStatus`): nunca crea el workspace aislado ni ninguna entidad. Responde `{ status: 'sdk-not-configured' | 'not-installed' | 'installed' }`; `installed` exige que el tag esté publicado.
- `POST /api/properties/:propertyAlias/sdk-install` («Verificar SDK», `approver`+, sin body): reusa `installAndPublishTrackingSdk` (`gtm/sdk-install-and-publish.ts`) y nunca oculta un error de GTM. Responde `{ status: 'sdk-not-configured' }`, `{ status: 'already-installed', tagId }`, `{ status: 'installed-and-published', tagId, containerVersionId }` o `{ status: 'installed-not-published', tagId }`. La interfaz muestra «SDK fue instalado» en los dos casos de éxito y vuelve a pedir el `GET` después de cada `POST` exitoso.
- Los dos `sdk-install` responden además, sin tocar GTM, `role-not-confirmed`, `not-managed`, `not-needed-hub`, `installed-on-hub` (con `tagId`, solo aviso) y `not-needed` (constructor solo nativo). Los estados por rol tienen prioridad.

**Estilos de etiquetado** (`ARCHITECTURE.md` 7.13), sin tool `gtm_*` para cambiarlos:

- `POST /api/properties/:alias/tagging-styles`, body `{ styles: ("sdk" | "native")[] }` (1 o 2, sin repetidos). Rol `editor`+, o `approver`+ si un constructor confirmado gana o pierde el SDK (al ganarlo se dispara la instalación). Devuelve la propiedad con `taggingStyles` normalizado.
- `GET /api/properties/:alias/tagging-styles/suggestion` (`viewer`+, solo lectura sobre la versión publicada): `{ sdkInstalled, sdkEventCount, nativeEventCount, nativeExamples: [{ tagName, eventName, triggerType }], suggestedStyles, allowedStyles, liveVersionRead }`. La sugerencia nunca se aplica sola.
- `GET /api/properties` incluye `taggingStyles` en cada propiedad.

**Roles y alcance de los contenedores** (`ARCHITECTURE.md` 12.5, `gtm/container-role-routes.ts`). El modelo solo los lee en el system prompt.

- `GET /api/organizations/active/container-roles` (sesión con organización activa): `{ roles: ContainerRoleRecord[], conflicts: string[] }`.
- `GET /api/properties/:propertyAlias/container-role` (`viewer`+): `ContainerRoleRecord` = `{ propertyAlias, roles: ('builder' | 'tracking')[], confirmed, confirmedAt, confirmedBy, scope: { type: 'domain' | 'subdomain' | 'routes', host, routes }, receivesFrom: string[] }`. Los roles no son exclusivos; `receivesFrom` puede incluir la propia propiedad si también es constructor.
- `PUT /api/properties/:propertyAlias/container-role` (`editor`+; `approver`+ si gana o pierde el rol de constructor o cambia su alcance, porque lleva a la publicación automática del SDK), body `{ roles: ('builder' | 'tracking')[] | null, scope?: { type, host?, routes? }, receivesFrom?: string[], taggingStyles? }`. Guardar es confirmar (`confirmedBy` = la persona); `[]` confirma como no gestionada y `null` quita la confirmación. `taggingStyles` (mismo formato, al menos uno) se guarda antes que los roles y antes de decidir el SDK. Un conflicto (dos constructores en la misma ruta) responde `400 VALIDATION_ERROR` y no guarda. Confirmar un constructor dispara `installAndPublishTrackingSdk` en segundo plano.
- `POST /api/properties/:propertyAlias/container-detection` (`editor`+), body opcional `{ urls?: string[] }` (por defecto el dominio de la propiedad y hasta 3 rutas enlazadas): `{ pages: [{ url, path, containerIds, platforms: [{ platform, id }], error? }], containers: [{ containerPublicId, managed, propertyAlias, suggestedRoles, reasons, scope, loadsOn, receivesFrom, currentRoles, currentRoleConfirmed }], platforms: [{ platform, platformId, loadsOn, scope, managedBy }], warnings }`. Solo sugiere: nunca guarda ni escribe en GTM.

**Política de ubicación de tags** (`ARCHITECTURE.md` 12.5): `GET` y `PUT /api/organizations/active/tag-placement-policy` (`gtm/tag-placement-routes.ts`, escritura con `requireOrgAdmin`). El chat solo la consume en el system prompt. El `PUT` devuelve además `sdkOnHubAliases` (distribuidores que ya tienen el SDK publicado).

**Conexiones de destino** (`SECURITY.md` §24): `GET`, `POST`, `PATCH` y `DELETE /api/properties/:alias/platform-consents` (lectura `viewer`+, escritura `editor`+). `POST` y `PATCH` aceptan `scope` (`null` = todo el alcance del contenedor) y, como el `GET`, devuelven `warnings`: solo el aviso de un mismo ID de destino que recibe desde dos contenedores en una ruta compartida.

**Contratos de evento:** `POST /api/event-contracts` (`gtm/event-contracts-routes.ts`). Confirmar un contrato entre dos propiedades es una acción humana; el modelo solo lo propone en el chat (`ARCHITECTURE.md` 12.2).

**Knowledge** (`gtm/knowledge-routes.ts`, `gtm/knowledge.ts`), vocabulario de eventos y parámetros de la organización. El chat solo lo lee (`buildSystemPrompt`, con el `type` de cada parámetro traducido entre paréntesis).

- `GET /api/organizations/active/knowledge` (sesión con organización activa): `{ events: KnowledgeEventEntry[], parameters: KnowledgeParameterEntry[] }`, con `KnowledgeEntry = { id, name, description }`, `KnowledgeParameterEntry = KnowledgeEntry & { type: ParameterType | null }` y `KnowledgeEventEntry = KnowledgeEntry & { parameters: KnowledgeParameterEntry[] }`. `parameters` en la raíz es la lista completa.
- `POST`, `PUT` y `DELETE /api/organizations/active/knowledge/events[/:id]` y `/knowledge/parameters[/:id]` (`requireOrgAdmin`). Body `{ name, description }` para eventos y `{ name, description, type? }` para parámetros, con `type` en `'text' | 'number' | 'currency' | 'date' | 'product_list'` o nulo. Responde 400 al llegar al tope (`MAX_KNOWLEDGE_EVENTS = 55`, `MAX_KNOWLEDGE_PARAMETERS = 32`), con un `type` inválido o con un nombre repetido en la organización (sin distinguir mayúsculas; en `PUT` la fila editada no cuenta contra sí misma).
- `POST /api/organizations/active/knowledge/events/:eventId/parameters` (body `{ parameterId }`) y `DELETE .../events/:eventId/parameters/:parameterId` (`requireOrgAdmin`): asocian o desasocian un parámetro a un evento. 400 si alguno no es de la organización activa; asociar dos veces es idempotente. Borrar un evento o un parámetro limpia sus asociaciones.

**Monitoreo GA4** (`ga4/routes.ts`). Configuración por propiedad y lectura, siempre de solo lectura sobre GA4. El chat de métricas lee un resumen server-side (`ga4/views.ts`), nunca una tool.

- `GET /api/properties/:propertyAlias/ga4/discovery` (`editor`+): `{ accounts: Array<{ name, displayName, properties: Array<{ propertyId, displayName }> }> }`, con `propertyId` sin el prefijo `properties/`.
- `GET /api/properties/:propertyAlias/ga4/mapping` (`viewer`+): `{ propertyAlias, organizationId, ga4PropertyId, measurementId, timezone, isDefault, state, createdAt, updatedAt }` o `null`.
- `POST` y `PUT /api/properties/:propertyAlias/ga4/mapping` (`editor`+, body `{ ga4PropertyId: string }`): crean o editan el mapeo y comprueban el tag de configuración de GA4 del contenedor. `POST` responde 400 si el alias ya tiene mapeo (relación 1:1). `DELETE` (`editor`+) responde `{ deleted: true }`. `POST .../ga4/mapping/revalidate` (`editor`+, sin body) repite solo la comprobación contra GTM («Probar conexión»).
- `GET /api/properties/:propertyAlias/ga4/health` (`viewer`+): `{ propertyAlias, linkState, dateHour, collectorStale, events: Array<{ eventName, count, previousCount, variationPct, status, anomalousRise, severity, outOfSetByCapacity }> }` o `null` sin mapeo. Tres capas independientes: `linkState` (`active`, `warning`, `disconnected`), `status` por evento (`sin_datos`, `normal`, `degradado`, `caido`) y `severity` (`critical`, `attention`, `growth`, `normal`, o `null` con `sin_datos`; mapeo único en `ga4/views.ts`). `previousCount` y `variationPct` comparan contra el mismo día de la semana y hora de la semana anterior; `variationPct` es `null` si `previousCount` es 0.
- `GET /api/ga4/health` (sesión): resúmenes `{ propertyAlias, linkState, collectorStale, dateHour, criticalCount, attentionCount, growthCount, outOfSetCount }` de las propiedades accesibles con mapeo (lista vacía si no hay ninguna).
- `GET /api/properties/:propertyAlias/ga4/health/trend?eventName=<nombre>&hours=<N>` (`viewer`+): `Array<{ dateHour, count }>` ascendente, últimas `hours` horas maduras (48 por defecto, tope 168). 400 sin `eventName`; `[]` sin mapeo o sin filas.
- `GET /api/properties/:propertyAlias/ga4/metrics?startDate=<YYYY-MM-DD>&endDate=<YYYY-MM-DD>` (`viewer`+): `{ propertyAlias, totalActiveUsers, totalSessions, totalRevenue, totalConversions, dailyData: Array<{ date, activeUsers, sessions, totalRevenue, conversions }> }`. 400 sin fechas; 404 sin mapeo.
- `GET /api/properties/:propertyAlias/ga4/segments?eventName=<nombre>&hours=<N>` (`viewer`+): `{ propertyAlias, eventName, byDevice: Array<{ name, count }>, byPlatform: Array<{ name, count }> }`. `hours` opcional (48, tope 168). 400 sin `eventName`; 404 sin mapeo.

**QA y Pendientes** (`qa/routes.ts`):

- `POST /api/properties/:propertyAlias/pending-items/run-qa`: única forma de encolar el QA de lo acumulado en un workspace (cola local, `jobs/local-scheduler.ts`). Body opcional `{ workspaceId?, itemIds? }`. Encola `pending`, `in_review`, `manual_required` y los rechazados (limpia `rejectedAt` al encolarlos), porque nada vuelve a encolar solo. `itemIds` acota el lote sin relajar la elegibilidad: un id no elegible se ignora. Si el item es mitad de un `event_contracts` confirmado, exige además `editor`+ sobre la propiedad pareja, donde también crea una versión y corre QA (`ARCHITECTURE.md` 12.3).
- `GET /api/pending-items/:id/qa-result`: `{ itemId, entityName, qaStatus, lastQaResult, rejectedAt, rejectedNote, qaSpec, manualPreviewResult, manualPreviewAt, manualPreviewBy, manualApprovalNote, manualApprovedBy, manualApprovedAt }`. `rejectedAt` y `rejectedNote` son la marca que pone `POST .../reject`. `qaSpec` (`{ baseUrl, interactions, expectedEvent, eventConfig? }`, el mismo que recibió `gtm_register_pending_item`) es la base del timeline de DebugView del panel; nunca se inventan pasos. «Abrir QA manual» usa `eventConfig` para armar el enlace en el cliente (`apps/frontend/lib/manual-qa-link.ts`).
- `POST /api/properties/:propertyAlias/pending-items/:id/manual-preview-opened` (`viewer`+, sin body): registra quién y cuándo abrió el QA manual (`recordManualPreviewResult(id, null, session.email)`). El enlace lo abre el navegador de la persona (`baseUrl` más `eventConfig` o `expectedEvent` en el parámetro `tracker_qa`, leído por el SDK en el sitio); la ruta nunca corre Playwright. 400 si el item no es de la propiedad.
- `POST /api/properties/:propertyAlias/pending-items/:id/approve-manually` (`approver`+), body `{ note: string }` obligatorio: salida para un item en `manual_required` con bloqueo persistente (`ARCHITECTURE.md` 7.9). 400 si el item no es de la propiedad o si `qaStatus` no es exactamente `manual_required`. `approveManually` (`gtm/pending-items.ts`) pone `qaStatus: 'approved'`, `reviewedAt` y la auditoría `manualApprovalNote`, `manualApprovedBy` y `manualApprovedAt`.

**Aprobación, publicación e historial** (`approval/routes.ts`, `rollback/routes.ts`). Todas crean o consumen registros de aprobación tras un clic humano:

- `POST /api/properties/:propertyAlias/versions` (`approver`+), body `{ workspaceId?, itemIds? }`: sin `itemIds` toma el workspace completo; con `itemIds` solo queda activo lo marcado y aprobado, y lo demás que cambió se pausa en el servidor (`ARCHITECTURE.md` 12.4). Responde `VALIDATION_ERROR` sin crear nada si la selección no coincide con ningún item, si no se puede leer la versión publicada o si hay un tag ajeno cambiado y activo.
- `POST /api/properties/:propertyAlias/publish` (`approver`+): revalida que la versión no tenga tags activos rechazados ni sin validar antes de crear el registro de aprobación.
- `POST /api/properties/:propertyAlias/reject`, `GET .../rejections`, `GET .../diff`, `GET .../publish-history`, `POST .../rollback` y `POST`/`DELETE .../publish-history/:id/deletion-request`.

**Selección visual asistida** (`browser/element-pick-routes.ts`):

- `GET /api/element-picks/:id` (`viewer`+ sobre la propiedad del pick): polling del chat sobre un pick pedido con `browser_request_manual_pick`. `{ status: 'pending' | 'fulfilled', result: unknown }`; nunca incluye la captura. En escritorio, mientras siga pendiente, consulta el Worker del espacio (`GET /qa/picks/:id`, sección 10) y consume la selección si ya llegó.
- `POST /api/element-picks/:id` (web): única ruta **sin sesión**. La llama el panel del SDK en el sitio del cliente a través de la ruta pública del frontend (`apps/frontend/app/api/element-picks/[id]/route.ts`, que reenvía de servidor a servidor, sin cookie y con CORS abierto). El token de la URL es la única autorización: un solo uso, vence a los 10 minutos (`consumeElementPick`, UPDATE atómico). Body `{ result: Record<string, unknown> }`, `bodyLimit` de 20 KB. Responde 400 con el mismo mensaje si el id no existe, ya se usó o venció.

**QA manual** (`browser/qa-link-routes.ts`):

- `POST /api/qa-links` (`viewer`+), body `{ propertyAlias, baseUrl, expectedEvent, eventConfig }`: `{ link, expiresAt }`. En escritorio firma con la clave Ed25519 del equipo (sobre `{ p, s, k }`) y responde `CONFIG_ERROR` si la propiedad no tiene espacio; en la web, HMAC con `QA_LINK_SECRET`.
- `POST /api/qa-links/verify` (web, sin sesión): `{ payload, signature }` → `{ valid }`.
- `GET /api/qa/signing-key` (con sesión, solo escritorio): `{ keyId, publicKey }`, la clave pública cruda (32 bytes) en base64url. Nunca la privada. Fuera de escritorio responde `VALIDATION_ERROR`.

**Organización:** `GET /api/organizations/:organizationId/deletion-status` y `POST`/`DELETE /api/organizations/:organizationId/deletion-request` (`auth/organization-deletion-routes.ts`). Por id explícito: cada ruta verifica server-side que quien llama pertenece a esa organización con el rol que corresponde.

> **Web, pendiente de retiro:** `POST /api/gtm-containers` y `/api/organizations/active/google-connection*` solo funcionan con las credenciales de la web (la lista permitida de Stape no admite crear contenedores) y se retiran con ella (`ROADMAP.md`).

### Campo `credential` (plumbing interno: no lo genera el modelo de IA)

Las tools que hablan con GTM (todas las de `GTMTools` **excepto** `gtm_register_pending_item`, `gtm_validate_custom_html`, `gtm_publish_version`, `gtm_rollback_to_version`, `gtm_export_catalog` y `gtm_query_catalog`, que no tocan un contenedor en vivo) reciben como **último parámetro opcional** un `credential`. Se documenta aquí una sola vez y no se repite en cada firma:

```typescript
type ResolvedGtmCredential =
  | { source: 'service_account' }
  | { source: 'oauth'; accessToken: string; accountId: string }
  | { source: 'stape'; userId: string };
```

En escritorio, `resolveAgentCredential()` y `resolvePublishCredential()` (`gtm/credentials.ts`) resuelven a `{ source: 'stape', userId }`: la conexión de quien tiene la sesión en el equipo. `service_account` y `oauth` son del código web pendiente de retiro. Reglas:

- **El modelo nunca lo completa.** `ai/chat-tool-access.ts` (`restrictToolsToAccessibleProperties`) resuelve la credencial de cada `propertyAlias` y la inyecta en cada tool call, **sobrescribiendo siempre** cualquier valor que el modelo haya incluido. Mismo principio que `approvalRecordId`.
- Las tools del modelo usan el camino `agent` de Stape, que no puede publicar (`SECURITY.md` §4.2).
- `gtm_publish_version` y `gtm_rollback_to_version` usan el camino `publish`, que solo se invoca después de verificar y consumir el registro de aprobación (`SECURITY.md` §25).

```typescript
interface GTMTools {
  // Lectura y contexto
  gtm_list_workspace_elements(propertyAlias: string, workspaceId: string): Promise<{
    tags: Tag[]; triggers: Trigger[]; variables: Variable[];
  }>;
  gtm_find_entity_by_name(
    propertyAlias: string, workspaceId: string,
    type: 'tag' | 'trigger' | 'variable', nameQuery: string
  ): Promise<{ exactMatch: Entity | null; similarMatches: Entity[] }>;
  gtm_scan_existing_container(propertyAlias: string): Promise<{ existingEntityCount: number }>;

  // Workspaces
  gtm_get_or_create_active_workspace(propertyAlias: string): Promise<{ workspaceId: string }>;
  gtm_create_isolated_workspace(propertyAlias: string, name: string, reason: string): Promise<{ workspaceId: string }>;
  gtm_get_workspace_status(propertyAlias: string, workspaceId: string): Promise<{ inSync: boolean; conflicts: ConflictEntity[] }>;
  gtm_sync_workspace(propertyAlias: string, workspaceId: string): Promise<{ synced: boolean; remainingConflicts: ConflictEntity[] }>;
  gtm_resolve_conflict(propertyAlias: string, workspaceId: string, entityId: string, favor: 'workspace' | 'latest'): Promise<void>;

  // Creación y edición
  // `TriggerConfig.customEventFilter` usa la forma SIMPLIFICADA: pares
  // {variable, equalsValue} en AND, donde `variable` es el nombre de la
  // variable sin {{ }} (triggerConfigToPayload en src/gtm/mappers.ts las
  // agrega). En un Custom Event el primer filtro es siempre
  // {variable:'_event', equalsValue:'custom.track'|'ecommerce.track'}:
  // `_event` es una variable integrada de GTM, no se crea ni se busca. Solo el
  // trigger de un evento puntual agrega el segundo filtro
  // {variable:'DataLayer - event_name', equalsValue:'<name del EventConfig en snake_case>'}.
  // Mandar la forma cruda de la API de GTM hace que GTM rechace el trigger.
  //
  // `TriggerConfig.filter` (la condición de URL del trigger, alcance del
  // evento) usa la forma CRUDA de `Condition`:
  // [{ type, parameter: [{type:'template', key:'arg0', value:'{{Page Path}}'},
  //                      {type:'template', key:'arg1', value:'/inicio'}] }]
  // arg0 es SIEMPRE la variable (`{{Page Path}}` para una ruta, `{{Page URL}}`
  // para una URL completa) y arg1 el valor. Los `type` válidos son los de
  // `Condition.ConditionType` de la API v2: equals | contains | startsWith |
  // endsWith | matchRegex | urlMatches | greater | greaterOrEquals | less |
  // lessOrEquals | cssSelector. El «matches RegEx» de la interfaz de GTM es
  // `matchRegex`; mandar el texto de la interfaz como `type` hace que GTM
  // rechace el trigger.
  //
  // Activadores NATIVOS (estilo `native`, ARCHITECTURE.md 7.13): campos
  // opcionales de TriggerConfig, validados en apps/backend/src/gtm/native-triggers.ts
  // antes de escribir:
  //   type: 'click' | 'linkClick' | 'formSubmission' | 'elementVisibility' |
  //         'scrollDepth' | 'historyChange' | 'timer' (también como en una
  //         exportación: LINK_CLICK, FORM_SUBMISSION…; se normaliza al valor
  //         de la API). Los demás tipos (PAGEVIEW, CUSTOM_EVENT, INIT…) pasan tal cual.
  //   filter: Condition[]: «se activa en» (ej. cssSelector sobre {{Click Element}}).
  //     arg0 siempre {{variable}}; selector CSS no vacío, ≤ 500 caracteres, una
  //     línea, sin < { } ni javascript:; regex válida; ≤ 20 condiciones.
  //   autoEventFilter?: Condition[]: «habilitar cuando», solo linkClick,
  //     formSubmission y timer (por defecto {{Page URL}} matchRegex .* cuando GTM lo exige).
  //   waitForTags?: boolean; waitForTagsTimeoutMs?: number (100–10000);
  //   checkValidation?: boolean, solo linkClick y formSubmission.
  //   timer?: { intervalMs (100–86400000), limit (1–1000), eventName? (gtm.timer) }, obligatorio en timer.
  //   elementVisibility?: { selectorType: 'css' | 'id', selector, firingFrequency?:
  //     'once' | 'oncePerElement' | 'manyPerElement', minPercentVisible? (1–100, 50),
  //     observeDomChanges? }, obligatorio en elementVisibility.
  //   scrollDepth?: { verticalPercentages: number[] (1–20 enteros distintos, 1–100) }, obligatorio en scrollDepth.
  // `uniqueTriggerId` y `parameter` crudo no se aceptan (los generan GTM o este
  // backend). Las variables integradas que usan las condiciones se habilitan
  // solas antes de crear el trigger.
  gtm_create_trigger(propertyAlias: string, workspaceId: string, config: TriggerConfig): Promise<Trigger>;
  // Edita un trigger: los campos del parche reemplazan los actuales y el resto
  // se conserva. Si cambia el tipo se descartan los campos propios del tipo
  // anterior (customEventFilter, autoEventFilter, espera, Timer, parameter,
  // uniqueTriggerId). Mismas validaciones que gtm_create_trigger.
  gtm_update_trigger(propertyAlias: string, workspaceId: string, triggerId: string, patch: Partial<TriggerConfig>): Promise<Trigger>;
  // Habilita variables integradas (lista cerrada BUILT_IN_VARIABLES de
  // gtm/native-triggers.ts: Page URL/Hostname/Path, Referrer, Event, Click
  // Element/Classes/ID/Target/URL/Text, Form Element/Classes/ID/Target/URL/Text,
  // History *, Scroll Depth Threshold/Units, Scroll Direction, Percent Visible,
  // On-Screen Duration). Acepta el nombre de {{ }} o el tipo de la API
  // (clickText). Idempotente: solo crea las que faltan. 1 a 30 por llamada.
  gtm_enable_built_in_variables(propertyAlias: string, workspaceId: string, types: string[]): Promise<{ enabled: string[]; alreadyEnabled: string[] }>;
  // Solo lectura sobre la versión publicada: cómo está etiquetado el contenedor
  // (misma forma de respuesta que la ruta de sugerencia de estilos).
  gtm_detect_tagging_style(propertyAlias: string): Promise<{
    sdkInstalled: boolean; sdkEventCount: number; nativeEventCount: number;
    nativeExamples: Array<{ tagName: string; eventName: string | null; triggerType: string }>;
    suggestedStyles: Array<'sdk' | 'native'>; allowedStyles: Array<'sdk' | 'native'>; liveVersionRead: boolean;
  }>;
  // Crea una variable (en la carpeta del agente y registrada como gestionada
  // por el agente). Caso central: la Data Layer Variable con la que un tag de
  // plataforma lee un dato del evento: type 'v' y
  // parameter [{type:'template', key:'name', value:'event_data.<parámetro>'},
  // {type:'integer', key:'dataLayerVersion', value:'2'}], referenciada después
  // como {{DataLayer - <parámetro>}}. Idempotencia: quien llama busca antes
  // (gtm_find_entity_by_name o gtm_list_workspace_elements) y reusa la
  // variable existente; esta tool siempre crea.
  gtm_create_variable(propertyAlias: string, workspaceId: string, config: VariableConfig): Promise<Variable>;
  // Instala (si falta) la plantilla OFICIAL de la galería de una plataforma y
  // la registra como gestionada por el agente (entidad 'template'). Idempotente
  // (detección por galleryReference.owner/repository). Exige consentimiento
  // registrado de esa plataforma para esa propiedad (`platform_consents`,
  // creado por el alta de la conexión en el detalle de la propiedad, pestaña
  // Plataformas). Sin consentimiento falla cerrado con VALIDATION_ERROR:
  // importar una plantilla mete código de terceros en el contenedor
  // (`acknowledgePermissions: true`). owner/repository nunca se adivinan;
  // `gallerySha` opcional fija la revisión.
  gtm_ensure_template_installed(
    propertyAlias: string,
    workspaceId: string,
    platform: string,
    galleryOwner: string,
    galleryRepository: string,
    gallerySha?: string
  ): Promise<{
    installed: true;
    alreadyExisted: boolean;
    template: {
      templateId: string;
      name: string;
      galleryOwner: string | null;
      galleryRepository: string | null;
      gallerySha: string | null;
      galleryHost: string | null;
    };
  }>;
  // Detalle de una plantilla instalada (solo lectura): nombre, origen en la
  // galería y los NOMBRES de sus campos declarados (extraídos de su
  // `templateData`; nunca se evalúa ni se ejecuta el JS de la plantilla).
  // Sirve para armar el tag de una plataforma de terceros sin inventar los
  // nombres de sus campos.
  gtm_get_template(
    propertyAlias: string,
    workspaceId: string,
    templateId: string
  ): Promise<{
    templateId: string;
    name: string;
    gallery: {
      templateId: string;
      name: string;
      galleryOwner: string | null;
      galleryRepository: string | null;
      gallerySha: string | null;
      galleryHost: string | null;
    } | null;
    fields: string[];
  }>;
  // Estado por plataforma de destino (solo lectura): lo que muestra el panel
  // de detalles de la propiedad y lo que el agente consulta antes de crear
  // tags. Detección en 3 niveles, siempre verificada contra GTM: (1)
  // consentimiento registrado (platform_consents), (2) plantilla oficial de la
  // galería instalada (por owner/repository), (3) etiqueta base creada en el
  // workspace y publicada en la versión live. Estado: 'no-consent' |
  // 'template-missing' | 'not-installed' | 'installed-not-published' |
  // 'installed'. La base se reconoce por nombre ([Agent] <nameHint>) o por
  // tipo y prefijo del ID (G- / AW- / DC-), así un cambio de nombre a mano no
  // la pierde. Cada plataforma suma `connections: [{ id, alias, platformId, scope }]`.
  gtm_get_platform_status(
    propertyAlias: string,
    workspaceId: string
  ): Promise<
    Array<{
      platform: string;
      label: string;
      state: 'no-consent' | 'template-missing' | 'not-installed' | 'installed-not-published' | 'installed';
      needsConsent: boolean;
      consent: { granted: boolean; revoked: boolean; platformId: string | null };
      template: { needed: boolean; detectable: boolean; installed: boolean; templateId: string | null; gallerySha: string | null };
      base: { nameHint: string; tagId: string | null; inLive: boolean } | null;
    }>
  >;
  // Plantillas oficiales de GTM (galería) instaladas en el workspace, solo
  // lectura. Detección por `galleryReference.owner` + `galleryReference.repository`
  // (nunca por nombre: tolera un cambio de nombre a mano) y `gallerySha` (la
  // revisión instalada, tal como la devolvió GTM). Paso previo a usar una
  // plataforma que no es nativa de Google (Meta, TikTok, Bing/UET, Clarity):
  // el tag lleva el `type` de la plantilla instalada y sus campos. Instalar la
  // plantilla (import_from_gallery) exige consentimiento humano registrado
  // (SECURITY.md §24).
  gtm_list_templates(
    propertyAlias: string,
    workspaceId: string
  ): Promise<
    Array<{
      templateId: string;
      name: string;
      galleryOwner: string | null;
      galleryRepository: string | null;
      gallerySha: string | null;
      galleryHost: string | null;
    }>
  >;
  // Los `parameter` (de tags y de variables) aceptan la forma completa de la
  // API, incluidos los anidados: type 'list' con `list` (las claves se
  // ignoran) y type 'map' con `map` (claves únicas). Así se arman los
  // `eventParameters` de un tag de GA4 (gaawe) o los campos de una plantilla
  // de terceros. La normalización de `html` (envolver en <script>) aplica
  // SOLO al html de nivel superior de un tag: los anidados son configuración,
  // no markup que GTM inyecte en la página.
  // Para un tag de EVENTO (html con window.tracker.registerEvent, ver el
  // contrato más abajo) el backend hace 2 normalizaciones deterministas, nunca
  // delegadas al criterio del modelo (ARCHITECTURE.md 7.7): (1) envuelve el
  // html en <script>...</script> si viene como JS sin etiqueta, porque GTM
  // inyecta el html como markup y el JS suelto queda como texto inerte. El
  // EventConfig queda tal cual, sin ninguna guardia: el tag del SDK
  // (buildTrackingSdkTagHtml) define el buzón de arranque en el trigger de
  // Init, así que el <script src> asíncrono puede llegar después y
  // registerEvent solo encola hasta que el SDK arranca. (2) Reemplaza un
  // firingTriggerId de "gtm.js" (Initialization - All Pages, el único en
  // BEFORE_SDK_TRIGGER_TYPES) por "[Agent] Page View - All Pages" (type
  // 'PAGEVIEW'): Init dispara en el mismo instante del gtm.js, antes de que el
  // SDK empiece a cargar, y ahí el buzón todavía no existe. Page View es el
  // valor por defecto y se respeta, igual que Dom Ready (Init es anterior en la
  // secuencia gtm.js → gtm.dom → gtm.load), un trigger de interacción (Click,
  // Custom Event, Form Submit) o un Window Loaded.
    // Config.type y config.firingTriggerId quedan tal cual si el tag no es de
    // evento.
    //
    // `config.platform` + `config.tagRole` (opcionales) son la PUERTA al type de
    // una plataforma de galería (Meta, TikTok, Clarity, LinkedIn): el tag NO
    // lleva un type fijo como los nativos (`gaawe`, `awct`), lleva el de la
    // plantilla instalada, `cvt_<galleryTemplateId>`, un id que solo conoce GTM
    // y que el modelo NO puede escribir. Con `type: 'gallery'` + `platform`
    // el backend lo resuelve contra la plantilla oficial (la instala si falta,
    // con el consentimiento ya registrado en platform_consents) y `tagRole`
    // indica si el tag es la base o un evento, para las plataformas que usan
    // una plantilla distinta en cada caso (TikTok: base de luratic, eventos de
    // tiktok). Un `cvt_...` explícito se valida contra las plantillas
    // instaladas en el workspace: si no corresponde a ninguna, falla cerrado.
    // Ver ARCHITECTURE.md 12.8 y src/gtm/gallery-tag-type.ts.
    gtm_create_tag(propertyAlias: string, workspaceId: string, config: TagConfig): Promise<Tag>;
  // Mismas 2 normalizaciones que gtm_create_tag, aplicadas sobre el resultado
  // de combinar el parche con el tag actual (un parche que no toca el html lo
  // conserva).
  gtm_update_tag(propertyAlias: string, workspaceId: string, tagId: string, patch: Partial<TagConfig>): Promise<Tag>;
    // Eliminación: ninguna pasa por QA, porque un borrado no necesita
    // validación de navegador; va directo a Aprobación. Las de trigger y
    // variable fallan cerrado si algún tag todavía las referencia
    // (firingTriggerId o {{nombre}} en parámetros): primero hay que quitar esa
    // referencia con gtm_update_tag, nunca limpieza en cascada.
    // gtm_delete_tag descarta los pending items de ese tag
    // (discardPendingItemsForEntity): si la entidad ya no existe, el item no
    // se puede probar ni aprobar.
    gtm_delete_tag(propertyAlias: string, workspaceId: string, tagId: string): Promise<void>;
  gtm_delete_trigger(propertyAlias: string, workspaceId: string, triggerId: string): Promise<void>; // falla si algún tag todavía lo referencia (firingTriggerId)
  gtm_delete_variable(propertyAlias: string, workspaceId: string, variableId: string): Promise<void>; // falla si algún tag todavía la referencia ({{nombre}})
  // `parameterDescriptions` (opcional, clave = nombre del parámetro del tag)
  // es la única oportunidad de que la IA describa en lenguaje simple qué
  // representa cada parámetro para este evento: el ciclo de QA es mecánico y
  // nunca vuelve a pasar por un modelo. Se fusiona en
  // published_events_catalog.parameters al publicar (src/catalog/reconcile.ts),
  // sin reemplazar una descripción que ya exista.
  // Contexto: si `entity` es un trigger o una variable, se resuelven los tags
  // dueños (resolveContextHeadIds) y se registra un pending item por cada tag.
  // Entidad sin tag dueño: no hace nada. El qaSpec se reutiliza del tag si ya
  // tiene un item previo.
  // `qaSpec.taggingStyle` ('sdk' | 'native', opcional): estilo del evento
  // (ARCHITECTURE.md 7.13). Si se omite, es el único estilo que admite la
  // propiedad, o 'sdk' si admite los dos; un estilo no admitido se rechaza.
  // Variante NATIVA: sin eventConfig, expectedEvent vacío (salvo un Custom
  // Event que el sitio ya empuja) y validación por red obligatoria:
  // platformExpectations con `event` (y los parámetros clave en `params`) o
  // networkMatchAll; un networkMatch suelto no alcanza (lo cumple la base).
  // Ejemplo: { baseUrl, taggingStyle: 'native', interactions: [{type:'click',
  // selector:'#cta'}], expectedEvent: '', platformExpectations: [{ platform:
  // 'ga4', event: 'cta_click', params: { section: 'home' } }] }. El runner
  // nunca espera el SDK ni vuelve a disparar custom.track para un item nativo.
  // QASpec = { baseUrl, interactions, expectedEvent, eventConfig?, networkMatch?, networkMatchAll? }.
  // El system prompt del chat pide incluir el mismo EventConfig que ya validó
  // con browser_preview_event_config, para el botón de QA manual
  // (ARCHITECTURE.md 7.8 y 7.9). Con ese EventConfig, el QA identifica el
  // evento en el dataLayer igual que el propio SDK: tipo genérico +
  // `event_name` (toSnakeCase del `name` del EventConfig, ARCHITECTURE.md 7.4).
  // `expectedEvent` solo se compara tal cual contra `entry.event` cuando el
  // evento no lo genera el chat (ya existía en el contenedor del cliente).
  // `networkMatch`/`networkMatchAll` son la validación por RED: para tags que
  // no emiten evento al dataLayer (etiquetas base) o cuando hay que probar el
  // hit de la plataforma. `networkMatch` pide que aparezca ALGUNO de los
  // fragmentos en la URL o en el cuerpo del request; `networkMatchAll` pide
  // TODOS, y así se exige que un tag de plataforma disparó **con su evento y
  // sus parámetros** (GA4: `en=<evento>` + cada `ep.<param>=<valor>`, que
  // viajan en el cuerpo del POST). Un fragmento genérico de dominio
  // (`google-analytics.com`) lo cumple la etiqueta base y da un falso
  // positivo. La comparación tolera la codificación (`%20`/`+`), así que el
  // valor se escribe tal cual (`ep.option=comenzar a estudiar`).
  // `expectHits` (entero ≥ 1) es la defensa contra DUPLICADOS: exige que el
  // número de hits (o de entradas del dataLayer) sea exactamente ese. El
  // resultado del QA trae la evidencia: `matchedNetworkFragments` y `hitCount`.
  // Un item sin `expectedEvent` NI fragmentos de red falla cerrado («no tiene
  // nada que validar»).
  // `platformExpectations` es la vía para lo común: en vez de fragmentos a
  // mano se pide «un hit de GA4 con el evento X y estos parámetros»
  // (platform/event/accountId/params) y el runner lo compara contra los hits
  // normalizados por la detección por red (ARCHITECTURE.md 7.11): reconoce
  // las 9 plataformas por host, path y forma del ID, extrae evento y
  // parámetros del query o del cuerpo (GA4 agrupa varios hits por POST;
  // TikTok manda JSON) y distingue «el cuerpo quedó abortado» de «el tag no
  // disparó».
  // `discoverySessionId`/`discoveryPickId` (opcionales, ARCHITECTURE.md 7.10.1):
  // el sessionId que devolvió browser_find_element o el pickId que devolvió
  // browser_request_manual_pick (purpose 'discover') al encontrar el
  // elemento, NUNCA del ciclo de QA. El backend adjunta al pending item una
  // foto tomada en ese momento (DiscoveryScreenshot = { screenshot,
  // capturedAt, source: 'automatic' | 'manual' }) sin que la imagen pase por
  // el contexto del chat. Ninguno es obligatorio; si el id venció o no
  // corresponde a la propiedad, el item se registra sin foto.
  gtm_register_pending_item(propertyAlias: string, workspaceId: string, entity: EntityRef, qaSpec: QASpec, parameterDescriptions?: Record<string, string>, discoverySessionId?: string, discoveryPickId?: string): Promise<void>;
  // `reason` es obligatorio (mismo criterio que gtm_create_isolated_workspace):
  // el panel de aprobación muestra por qué quedó pausado un tag.
  gtm_pause_tag(propertyAlias: string, workspaceId: string, tagId: string, reason: string): Promise<void>;
  gtm_unpause_tag(propertyAlias: string, workspaceId: string, tagId: string): Promise<void>;

  // Atribución
  // Renombra con el prefijo [Agent] (si no lo tiene), mueve a la carpeta del
  // agente (AGENT_FOLDER_NAME = APP_NAME) y registra en
  // agent_managed_entities. `workspaceId` es obligatorio porque renombrar y
  // mover son operaciones de workspace.
  gtm_adopt_entity(propertyAlias: string, workspaceId: string, entityType: 'tag' | 'trigger' | 'variable', entityId: string): Promise<void>;

  // SDK de tracking (ARCHITECTURE.md 7.7 y sdk/README.md)
  // Instala (si no existe) el tag único `[Agent] SDK de Tracking`: un
  // <script src="<sdkOrigin>/sdk/v1/tracking-sdk.js"> (el Worker del espacio
  // de la propiedad, gtm/sdk-origin.ts; no hay SDK central) disparado por el
  // trigger "Initialization - All Pages" (`type: 'INIT'`, en mayúsculas), que
  // se crea si el contenedor no lo tiene. Idempotente: nunca duplica el tag ni
  // el trigger (`alreadyExisted: true` la segunda vez). Sin espacio asociado a
  // la propiedad (`gtm_properties.sdk_origin` nulo) devuelve
  // `{ installed: false, reason: 'sdk-not-configured' }` sin tocar GTM; nunca
  // inventa una URL. Lanza AppError si el trigger integrado no aparece en el
  // workspace (ej. contenedor server-side): falla cerrado, nunca crea un
  // trigger personalizado en su lugar. Se llama al conectar una propiedad
  // (POST /api/gtm-onboarding/setup) y como respaldo desde el chat, antes del
  // primer gtm_create_tag o gtm_register_pending_item de tracking en cada
  // propiedad.
  // Punto único de decisión (tracking-sdk-hub.ts, ARCHITECTURE.md 12.5 y
  // 7.13): solo un constructor confirmado que admite el estilo `sdk` recibe
  // el SDK. Si no, sin tocar GTM y con un mensaje para el modelo:
  // distribuidor (`not-needed-hub`), no gestionado (`not-managed`), rol sin
  // confirmar (`role-not-confirmed`) o constructor solo nativo (`not-needed`).
  gtm_ensure_tracking_sdk_installed(propertyAlias: string, workspaceId: string): Promise<
    | { installed: false; reason: 'sdk-not-configured' }
    | { installed: false; reason: 'not-needed-hub' | 'not-managed' | 'role-not-confirmed' | 'not-needed'; message: string }
    | { installed: true; alreadyExisted: boolean; tagId: string }
  >;

  // Validación y QA
  gtm_validate_custom_html(html: string): Promise<{ valid: boolean; errors: string[]; warnings: string[] }>;
  gtm_quick_preview_check(propertyAlias: string, workspaceId: string): Promise<{ compilerError: boolean; syncStatus: SyncStatus }>;
    gtm_bind_qa_environment(propertyAlias: string, containerVersionId: string): Promise<{ environmentId: string; authorizationCode: string }>;
    // Reusa el environment estándar `latest` en solo lectura (nunca lo crea ni
    // lo reautoriza: eso exige permiso de publicación). `latest` sirve la
    // última versión CREADA, no la publicada: la que el ciclo crea con
    // gtm_create_version desde el workspace del item justo antes de correr el
    // QA. Antes de abrir el navegador, `runQaCycleForItem` verifica que esa
    // versión CONTENGA la entidad del item (`assertEntityPresentInVersion`).

  // Versionado
  gtm_create_version(propertyAlias: string, workspaceId: string, name: string): Promise<{ containerVersionId: string }>;
  gtm_delete_version(propertyAlias: string, containerVersionId: string): Promise<void>;
  gtm_cleanup_discarded_versions(propertyAlias: string, versionIds: string[]): Promise<void>;

  // Publicación y rollback (camino `publish`, control humano obligatorio)
  gtm_publish_version(propertyAlias: string, containerVersionId: string, approvalRecordId: string): Promise<{ published: boolean }>;
  gtm_rollback_to_version(propertyAlias: string, targetVersionId: string, approvalRecordId: string): Promise<{ published: boolean }>;

  // Documentación
  gtm_export_catalog(filters: CatalogFilters, format: 'xlsx' | 'csv'): Promise<{ fileUrl: string }>;
  // Responde preguntas sobre lo publicado directamente en el chat
  // (REQUIREMENTS.md 1.4 y 16.7). Mismas filas que el Catálogo de eventos
  // (DATABASE.md, published_events_catalog), sin paginar.
  gtm_query_catalog(filters: CatalogFilters): Promise<CatalogEntry[]>;
}
```

### Contrato `window.tracker.registerEvent(config: EventConfig)`: no es una tool MCP

El script que el chat genera para cada tag de tracking (system prompt en `ai/chat-prompt.ts`, sección «Qué genera el chat por evento») nunca escribe lógica de DOM a mano: arma un `EventConfig` y lo pasa a `window.tracker.registerEvent(config)`, el punto de entrada del SDK (`sdk/tracking-sdk.js`, instalado una vez por sitio con `gtm_ensure_tracking_sdk_installed`). El schema completo (`EventConfig`, `ParameterSource`, `TriggerType`, `MultiTriggerMode`, `EventParameter`, `PageFilter`, `SectionFilter`, `StorageConfig`, `XHRConfig`, `PostMessageConfig`, `StorageChangeConfig`) no se duplica en ningún documento: el motor, `sdk/tracking-sdk.js`, es la fuente de verdad, y `sdk/README.md` («Cómo se usa») explica los comportamientos que conviene conocer.

El html final de cada tag lleva ese script **envuelto en `<script>...</script>`** (el EventConfig queda tal cual, sin ninguna guardia) y se dispara por defecto en **Page View** (`[Agent] Page View - All Pages`); **Dom Ready también sirve** y se respeta. El backend reemplaza solo **Init**, el trigger del tag del SDK, que corre en el mismo instante del `gtm.js` y puede disparar antes de que exista el buzón de arranque (`gtm_create_tag` y `gtm_update_tag`, arriba).

```typescript
interface BrowserTools {
  browser_run_qa_suite(config: {
    baseUrl: string;
    authorizationCode: string;
    environmentId: string;
    // `eventConfig` (opcional) es el mismo EventConfig que produjo el evento:
    // con él, el matcher del dataLayer sale del propio SDK (tipo +
    // event_name de su `name`); sin él, `expectedEvent` se compara tal cual
    // contra `entry.event`. El ciclo de QA (run-qa-cycle.ts) lo toma solo de
    // `pending_items.qaSpec.eventConfig` (ARCHITECTURE.md 7.4).
    items: Array<{ itemId: string; interactions: Interaction[]; expectedEvent: string; eventConfig?: Record<string, unknown> }>;
  }): Promise<QASuiteResult[]>;
  // «Preview 1» (ARCHITECTURE.md 7.8): valida un EventConfig recién armado
  // contra la página real SIN tocar GTM: no crea versión, no liga un
  // Environment, no inyecta gtm_auth/gtm_preview. Inyecta el SDK que trae la
  // app (sdk/tracking-sdk.js) con page.addScriptTag({ content }) y llama
  // window.tracker.registerEvent(eventConfig), la misma superficie que corre
  // en producción. Se llama ANTES de gtm_create_tag/gtm_register_pending_item.
  // «Preview 2» es browser_run_qa_suite, que sí usa un Environment y confirma
  // que el tag configurado en GTM se ejecuta. Reusa QASuiteResult (aquí un
  // único resultado, porque valida un solo EventConfig por llamada).
  // eventConfig es opaco a propósito: se pasa tal cual a
  // window.tracker.registerEvent; el schema vive en sdk/tracking-sdk.js.
  // El botón «Abrir QA manual» (item en manual_required) NO llama a esta tool
  // ni a ninguna ruta HTTP: arma un enlace en el cliente con este mismo
  // EventConfig y lo abre en el navegador de la persona; el SDK instalado en
  // el sitio corre la validación ahí (manual-qa-link.ts, sdk/tracking-sdk.js).
  browser_preview_event_config(
    baseUrl: string,
    eventConfig: Record<string, unknown>,
    interactions: Interaction[],
    expectedEvent: string
  ): Promise<QASuiteResult>;
  // Para «trackear el botón de Cotizar» (o «todos los productos») sin saber
  // CSS ni IDs (ARCHITECTURE.md 7.6): busca por rol ARIA (button/link, cubre
  // íconos con solo aria-label) contra baseUrl y compara `description` en
  // lenguaje simple.
  // mode: 'single' (por defecto), un elemento puntual: devuelve exactMatch
  // si hay un único candidato claro, o similarMatches ante ambigüedad.
  // mode: 'pattern', un componente REPETIDO («todos los X», «cada Y», o el
  // nombre de un componente reconocible: header/footer/card/producto):
  // devuelve patternMatches, cada uno con un `selector` YA GENERALIZADO
  // (cubre todas las instancias actuales, por la clase del contenedor
  // compartido). Todos los selectores son CSS normal (nunca una referencia
  // efímera): se guardan en pending_items.qaSpec y se reusan en otra sesión
  // de navegador. `sessionId` reusa las sesiones de browser_run_qa_suite:
  // ante ambigüedad o sin resultados, browser_screenshot(sessionId) muestra
  // la página para que la persona confirme; nunca se elige un candidato solo.
  // `blocked`: presente cuando page.goto o la búsqueda fallaron por un
  // bloqueo externo (CAPTCHA, detección de bots); ahí exactMatch,
  // similarMatches y patternMatches quedan vacíos y no son confiables. El
  // chat no reintenta esta tool contra el mismo baseUrl en el resto de la
  // conversación y llama a browser_request_manual_pick.
  // ElementCandidate.selector se arma con @medv/finder (MIT, inyectado una
  // vez por página, finder-injection.ts): el selector más corto que además
  // VERIFICA ser único contra el DOM, con nth-child como alternativa.
  // ElementCandidate.section trae el contexto de la sección o contenedor
  // donde vive el elemento (el mismo ancestro clasificado que agrupa
  // PatternMatch), para analizar la sección antes de dar por bueno el
  // selector. `null` si no hay ningún ancestro clasificado.
  browser_find_element(
    baseUrl: string,
    description: string,
    mode?: 'single' | 'pattern'
  ): Promise<{
    sessionId: string;
    exactMatch: ElementCandidate | null;
    similarMatches: ElementCandidate[];
    patternMatches: PatternMatch[];
    blocked?: { reason: string };
  }>;
  browser_get_datalayer(sessionId: string): Promise<DataLayerEvent[]>;
  browser_get_network_calls(sessionId: string, filter: string): Promise<NetworkCall[]>;
  browser_screenshot(sessionId: string): Promise<{ path: string }>;
  // Selección visual asistida (ARCHITECTURE.md 7.10): plan B EXCLUSIVO para
  // cuando browser_find_element o browser_preview_event_config devuelven un
  // bloqueo, nunca una alternativa voluntaria. `triggerType` y `purpose` los
  // decide el chat por lo que la persona describió; nunca se le pregunta en el
  // panel qué tipo de evento es. `purpose: 'discover'` busca sección y
  // elemento antes de que exista ningún tag; `purpose: 'validate'` prueba un
  // eventConfig ya armado (reemplaza Preview 1) y ahí eventConfig es
  // obligatorio. Con 'discover', el panel del SDK pide además permiso de
  // pantalla (getDisplayMedia) para capturar una foto del elemento marcado;
  // esa foto viaja aparte de `result` y se adjunta al pending item solo
  // cuando el modelo pasa este `pickId` como `discoveryPickId`. Devuelve un
  // enlace de un solo uso, válido 10 minutos, que se muestra como botón
  // «Abrir selector en el sitio», nunca como texto plano ni con un selector
  // o token visible. `requestedBy` es plumbing interno (mismo principio que
  // `credential`): el backend lo sobrescribe siempre con el userId de la
  // sesión.
  browser_request_manual_pick(
    propertyAlias: string,
    baseUrl: string,
    triggerType: 'click' | 'view' | 'form-submit' | 'storage-change' | 'network' | 'postmessage',
    purpose: 'discover' | 'validate',
    eventConfig?: Record<string, unknown>,
    requestedBy?: string // plumbing interno, ver arriba
  ): Promise<{ pickId: string; link: string }>;
}

interface ElementCandidate {
  selector: string;
  visibleText: string;
  tagName: string;
  /** Ubicación aproximada en la página (bounding box contra viewport); ayuda a desambiguar con una pista de ubicación («está en el header»). */
  position: 'header' | 'footer' | 'left' | 'center' | 'right' | 'unknown';
  /** Contexto de la sección o contenedor donde vive el elemento; `null` si no hay ningún ancestro clasificado. */
  section: { selector: string; description: string } | null;
}

/** mode: 'pattern': un componente repetido (Product Card, CTA de footer, etc.), pensado para cubrir todas las instancias actuales y futuras. */
interface PatternMatch {
  selector: string;
  instanceCount: number;
  /** Hasta 3 textos de ejemplo de las instancias encontradas, para que la persona confirme «esto es lo que veo». */
  sampleTexts: string[];
  position: 'header' | 'footer' | 'left' | 'center' | 'right' | 'unknown';
}
```

---

## 7. Conexión con Google mediante Stape (HTTP)

Rutas del backend local para la conexión de cada persona. Todas exigen sesión salvo el retorno de autorización.

| Método y ruta | Entrada | Respuesta |
|---|---|---|
| `GET /api/google/status` | | `{ email, anyAccount, connections: { gtm, ga4 }, accounts, errors, snapshot }`. Cada conexión es `connected`, `disconnected` o `reconnect`. `accounts` y `errors` van por servicio. |
| `POST /api/google/connect` | `{ server: 'gtm' \| 'ga4' }` | `{ authorizationUrl }`, o `null` si ya estaba autorizada. La interfaz abre la dirección en el navegador del sistema. |
| `GET /api/google/callback` | `state`, `code` | Página breve. El `state` es de un solo uso y vence a los 10 minutos. |
| `POST /api/google/sync` | | `{ snapshot, failed: [{ server, message }] }` |
| `DELETE /api/google/connection?server=gtm\|ga4` | `server` | `204`. Borra el acceso de ese servicio y lo sincronizado de él; el otro no cambia. |

`snapshot`: `{ syncedAt, gtm: [{ accountId, name, containers: [{ containerId, publicId, name }] }], ga4: [{ accountId, name, properties: [{ propertyId, name }] }] }`. Los contenedores de servidor no se incluyen.

Variables: `STAPE_GTM_URL` y `STAPE_GA4_URL` (opcionales, solo `https`), `GTM_AGENT_DATA_DIR`, `PORT`.

El alta de propiedades (`/api/gtm-onboarding/*`, sección 6) usa esta conexión: no otorga permisos a otras cuentas y exige que la cuenta de Google de la persona vea el contenedor.

Cuenta admitida: en producción, solo la del correo de la cuenta de GTM Tracking Agent (GTM y GA4). Con `GTM_AGENT_GOOGLE_ANY_ACCOUNT=enabled`, que define `dev:desktop`, se admite cualquiera y `anyAccount` es `true`; con `NODE_ENV=production` la variable no tiene efecto.

## 8. Suscripción de ChatGPT (HTTP)

Se registran únicamente con `GTM_AGENT_DESKTOP_AUTH=enabled`.

| Método y ruta | Entrada | Respuesta |
|---|---|---|
| `GET /api/chatgpt/status` | | `{ connected, email }` |
| `POST /api/chatgpt/connect` | | `{ authorizationUrl }` |
| `GET /auth/callback` | `state`, `code`, `client_id` | Página breve. Sin sesión; `state` de un solo uso, 10 minutos. |
| `GET /api/chatgpt/models` | | `{ models: [{ id, name }] }` |
| `POST /api/chatgpt/model` | `{ model }` | Guarda el proveedor `chatgpt` como modelo del chat. |
| `DELETE /api/chatgpt/connection` | | `204`. Revoca en OpenAI y borra el acceso. |

## 9. Chat: tarjeta de proceso

`chat_report_process` es una herramienta de presentación definida en `apps/backend/src/ai/process-report.ts`. No es una tool MCP, no toca Tag Manager ni la base, y no se registra en el chat de monitoreo.

Entrada: `{ title, summary, status: 'completed' | 'in_review' | 'pending' | 'rejected', question?: { text, options[2..4] }, request?: { text, items?: [{ title, detail }], field: 'url' | 'text' }, details?: [{ label, value }] }`.

El turno termina cuando la tarjeta se entrega. Se rechaza si el contenido filtra las instrucciones del sistema. El backend envía en la metadata del mensaje `stepTimes` (hora de cada resultado de herramienta, por `toolCallId`).

En la interfaz (`apps/frontend/lib/process-card.ts`) los pasos salen de las herramientas ejecutadas. Nunca se muestra «Completado» si no hubo acciones o si el último intento de alguna falló.

## 10. Versión del servicio de un espacio (Worker)

`GET /v1/version` en el Worker del espacio. Firmada por un dispositivo registrado, como todo `/v1/*`; cualquier integrante activo. No devuelve secretos.

Respuesta: `{ workerVersion, schemaVersion, appliedSchemaVersion, compatibleFrom, role, owner: { email, displayName } | null, sdk: { version, source, installedAt, path } | null }`.

- `workerVersion` y `schemaVersion` salen de `apps/cloudflare/src/release.json` (Worker 7, esquema 10).
- `appliedSchemaVersion`: número de la última migración registrada en `d1_migrations`; `null` si no se puede leer.
- `compatibleFrom`: versión más antigua del escritorio que este Worker atiende (`workerVersion - 1`).
- `sdk`: SDK de tracking que sirve este Worker, anotado por el escritorio solo después de comprobar que lo sirve (`gtm_agent_sdk_install`). `source` es `bundled` (el de la app) o `release` (un release firmado). `null` si todavía no se anotó.
- Un Worker sin esta ruta responde `404 not_found` y el escritorio lo trata como versión 1.

Ubicación del espacio en Cloudflare (solo quien organiza; `403 owner_required` para el resto): `GET /v1/space/location` responde `{ location: { cloudflareAccountId, workerName, databaseName, databaseId, updatedAt } | null }`; `PUT /v1/space/location` recibe `{ cloudflareAccountId, workerName, databaseName, databaseId }` y responde `{ location }`, con `400 invalid_location` si un dato no es válido y `400 location_mismatch` si en `*.workers.dev` el nombre del Worker no es el de su dominio. Sin secretos.

SDK de tracking como archivos estáticos (públicos, sin invocar el Worker): `GET /sdk/v1/tracking-sdk.js`, `/sdk/v1/tracker-qa.js` y `/sdk/v1/sdk-manifest.json`, con CORS abierto (`Access-Control-Allow-Origin: *`), `X-Content-Type-Options: nosniff` y `Cache-Control` corto con `must-revalidate` (`apps/cloudflare/public/_headers`). Los escribe la creación y la actualización del espacio; la API no usa la ruta `/sdk/`.

Backend local (no del Worker): `PUT /api/properties/:propertyAlias/sdk-space` (rol `admin`) asocia la propiedad al espacio atestiguado por el encabezado `x-gtm-agent-space-attestation` (token `gtm-agent-space+jwt` que firma el proceso principal; sin cuerpo) y responde `{ sdkOrigin, changed }`. `POST /api/gtm-onboarding/setup` acepta el mismo encabezado. `GET /api/properties/:propertyAlias/sdk-install-options` devuelve además `sdkOrigin` (el origen que la CSP del sitio debe permitir) y snippets vacíos si la propiedad no tiene espacio.

IPC del escritorio (solo la ventana de la aplicación): `identity.spaceAttestation({ key })`, `sdkUpdate.status({ key })` y `sdkUpdate.apply({ key, version })` (`apps/desktop/src/sdk-update-ipc.cjs`). `status` responde `{ ok, state: 'up_to_date' | 'update_available' | 'error', installedVersion, bundledVersion, release: { version, notes, minAppVersion } | null, canUpdate, reason }`; `apply` solo despliega la versión que la persona vio.

Enlaces de QA en escritorio (`apps/cloudflare/src/routes/qa.ts`, `SECURITY.md` §30):

- `PUT /v1/qa/keys` (firmada, integrante activo), body `{ keyId, publicKey }`: registra o renueva la clave pública Ed25519 del equipo y responde `{ keyId, registeredAt }`. `400 invalid_qa_key` si el id no es `base64url(SHA-256(publicKey))[0:16]` o la clave no es válida, `409 qa_key_conflict` si la clave es de otra persona y `409 space_update_required` sobre un esquema anterior a `0010`. Hasta 10 claves por persona.
- `POST /qa/verify` (pública, CORS `*`, 60 por IP y minuto), body `{ payload, signature, keyId }` (128 KB como máximo): `{ valid }`. Nunca 4xx por una firma inválida o un enlace vencido.
- `POST /qa/picks/:id` (pública, CORS `*`, 20 por IP y minuto), body `{ payload, signature, keyId, result, screenshot? }` (3 MB como máximo): `{ recorded: true, screenshotDropped }`. `403 invalid_signature` (firma inválida o `payload.id` distinto), `410 pick_expired`, `409 pick_already_submitted` (solo cuenta el primer envío), `413 result_too_large` (resultado de más de 64 KB). Una captura de más de 1,9 MB se descarta.
- `GET /qa/picks/:id` (para el backend local, 120 por IP y minuto) con `x-gtm-agent-qa-key`, `x-gtm-agent-qa-timestamp` (epoch ms, ±5 min) y `x-gtm-agent-qa-signature` (Ed25519 en base64url sobre `GET /qa/picks/:id
<timestamp>`): `{ status: 'pending' | 'fulfilled', result, screenshot }`. `401 invalid_signature` si la firma no es de una clave vigente. Una selección de otra clave se informa como `pending`.
- IPC: `desktopBridge.registerQaKey({ key })` (`space:register-qa-key`): el proceso principal lee la clave pública de `GTM_AGENT_DATA_DIR/qa-signing-key.pem` y la registra en ese espacio; responde `{ ok: true, keyId }` o `{ ok: false, error }` (`qa_key_unavailable` si el backend todavía no la creó).

Las operaciones de `space:run` responden `{ ok: false, status: 0, error: 'space_update_required' | 'app_update_required' }` mientras el espacio exige actualizar.

### Identificación pública del espacio

`GET /gtm-agent-space` en el Worker del espacio. **Sin firma ni dispositivo**: es la única ruta fuera de `/v1/*` que informa algo del espacio, y solo lo que no es secreto ni personal. No cambia nada.

Respuesta: `{ marker: 'gtm-agent-space', protocol: 1, spaceId: string | null, state: 'creating' | 'awaiting_setup' | 'ready' | 'unknown', step: string | null, bootstrapped: boolean, workerVersion, schemaVersion, appliedSchemaVersion }`.

- `spaceId`, `state` y `step` salen de `gtm_agent_space_meta` (`null` y `unknown` si la fila no existe). `state` es siempre `ready` cuando el alta ya se hizo (`bootstrapped`).
- Nunca devuelve el nombre del espacio, el correo de quien organiza ni su hash (`owner_email_hash`), ni dirección alguna de recursos de Cloudflare.
- La usa el escritorio para reconocer un servicio de GTM Tracking Agent y comparar versiones sin un dispositivo registrado (`space-discovery.cjs`) y, tras publicar, como comprobación de salud de una actualización (`healthCheck` de `space-update.cjs`).
- Compatibilidad: un Worker v5 responde en `GET /relay-space` con `marker: 'relay-space'`, y la cabecera de prueba de ese Worker es `X-Relay-Proof`. El escritorio prueba los dos formatos durante la ventana de una versión (`LEGACY` en `space-meta.cjs`, `space-client.cjs`; `SECURITY.md` §26).

### Canales del escritorio para el ciclo de vida de espacios

Solo el proceso principal de Electron (`preload.cjs`, `window.desktopBridge.spaceLifecycle`); todos exigen la cuenta de la sesión desbloqueada y validan cada campo:

| Canal | Entrada | Salida |
|---|---|---|
| `space-lifecycle:detect` | `{ accountId }` (cuenta de Cloudflare) | `{ ok, spaces: [{ kind: 'own_complete' \| 'own_partial', resourceName, name, ... }], foreignComplete, foreignPartial, directoryAvailable }` o `{ ok: false, error, message }`. De otras personas solo el conteo. |
| `space-lifecycle:connect` | `{ accountId, resourceName }` | Entra a un espacio propio completo: `{ ok, space }`. |
| `space-lifecycle:resume` | `{ accountId, resourceName, displayName? }` | Retoma una creación interrumpida propia hasta el alta: `{ ok, space }`. |
| `space-lifecycle:delete` | `{ accountId, resourceName, confirmName }` | Elimina una creación a medias propia (`confirmName` igual a `resourceName`): `{ ok }`. |
| `space:create` | además `allowAnother?` | Sin `allowAnother`, rechaza con `space_exists` si ya hay un espacio propio completo en esa cuenta. |
| `space-update:rollback` | `{ key }` | Vuelve el Worker a la versión anterior a la última actualización: `{ ok, rolledBack, verified }`. |

Canales IPC de actualización (`apps/desktop/src/space-update-ipc.cjs`, expuestos como `window.desktopBridge.spaceUpdate`): `check({ key })`, `apply({ key })` y `setAuto({ key, auto })`. `apply` responde `{ ok: true, updated, migrationsApplied, verified, workerVersion }` o `{ ok: false, error, detail? }` con `error` en `update_in_progress`, `update_locked`, `migration_failed`, `deploy_failed`, `cloudflare_not_connected`, `cloudflare_account_unavailable`, `cloudflare_failed`, `app_update_required`, `not_on_this_computer` u `owner_required`. Diseño en `ARCHITECTURE.md` 2.2, «Actualización de espacios».

## 11. Validación en vivo del Catálogo (HTTP)

Rutas en `apps/backend/src/catalog/validation/routes.ts`. No son tools MCP y ninguna llama a GTM ni publica. Permisos por propiedad (`lib/authorize.ts`): `viewer`+ para leer, `editor`+ para validar, cambiar la frecuencia y corregir. Un id de otra propiedad responde igual que uno inexistente.

- `GET /api/catalog` y `GET /api/properties/:alias/catalog`: cada fila trae `health` (`null` si está revertida): `{ status: 'activo'|'degradado'|'fallido'|'pendiente'|'inactivo', possibleFalseAlarm, reason, lastAttemptOutcome, lastOutcome, lastValidatedAt, lastAttemptAt, lastCheckedVia, frequencyHours, frequencyOverride, ga4Status, queued, correctionStartedAt }`. Filtro `?health=<estado>` (400 si no es uno de los cinco).
- `POST /api/properties/:alias/catalog/validations` (`editor`+), body `{ ids: string[] }` (1 a 100): encola «Volver a validar». Responde `{ queued, alreadyQueued, skipped }`. 400 si ninguno está publicado en esa propiedad.
- `GET /api/properties/:alias/catalog/:id/validations` (`viewer`+): últimas 20 validaciones con `outcome`, `reason`, `trigger`, `checkedVia`, `evidence` (incluye `blockedPlatformHits` y `blockedSiteRequests`: lo que se capturó y se detuvo para no generar tráfico real) y `possibleFalseAlarm`.
- `GET /api/properties/:alias/validation-settings` (`viewer`+) y `PUT` (`editor`+, body `{ frequencyHours: 1|6|12|24 }`): frecuencia de la propiedad. Responde `{ frequencyHours, options }`.
- `PUT /api/properties/:alias/catalog/:id/validation-frequency` (`editor`+), body `{ frequencyHours: 1|6|12|24|null }`: frecuencia propia del evento; `null` vuelve a la de la propiedad.
- `POST /api/properties/:alias/catalog/corrections` (`editor`+), body `{ ids: string[] }` (1 a 10, todos de esa propiedad): marca los eventos «Pendiente» y devuelve `{ propertyAlias, ids, message }`, el primer mensaje del chat con etiqueta, activador, página, interacciones de la prueba, última validación y motivo. El texto del sitio (dataLayer) no entra al mensaje. La interfaz abre una conversación nueva con esa propiedad y lo envía; el cambio sigue Pendientes, validación y Aprobación. Nunca publica.
- `DELETE /api/properties/:alias/catalog/:id/correction` (`editor`+): descarta la corrección abierta (204).
- `GET /api/catalog/health-summary` (sesión): `{ failed, degraded, pending, failedEvents[≤20] }` de las propiedades accesibles. Alimenta el contador del menú y el aviso del Catálogo.
- `PUT /api/users/:userId/notification-preferences` acepta `notifyValidationFailures` (por defecto `true`).

Programación: `jobs/local-scheduler.ts` (`runValidations`, al abrir la app y cada 15 minutos) solo encola lo vencido. Además, `ga4/tick.ts` llama a `onGa4HealthEvaluated` y valida enseguida un evento cuando GA4 detecta una caída nueva.

## 12. Cuentas de escritorio (Worker del espacio y directorio)

No son tools MCP. Las llama solo el proceso principal de Electron; cada solicitud al Worker del espacio va firmada por el dispositivo (`X-GTM-Agent-Proof`). El correo se normaliza igual en todos lados con `shared/account-rules/email-rules.js` (sin espacios a los lados, Unicode NFC, minúsculas, dominio IDN en ASCII) y solo se aceptan Gmail o correos de empresa: los proveedores personales se bloquean por marca con cualquier dominio de nivel superior o de país y sus subdominios (`hotmail.es`, `yahoo.com.mx`, `mail.yahoo.com`).

Worker del espacio (`apps/cloudflare`):

| Método y ruta | Entrada | Respuesta |
|---|---|---|
| `POST /v1/auth/login` | `{ email, key }` | `201` con `{ spaceName, deviceId, member, notices }`. `401 invalid_credentials` exista o no el correo; `403 access_revoked` solo si la clave es correcta y la persona ya no está en el espacio; `429 try_later` con `retryAfterSeconds`. |
| `POST /v1/auth/reset` | `{ token, key, email? }` | Igual que el inicio de sesión. Cierra los otros dispositivos de la persona y deja un aviso `password_reset`. |
| `POST /v1/invitations/accept` | `{ token, key, email?, displayName? }` | Igual. Si la persona ya era integrante activa, cierra sus otros dispositivos, sus aprobaciones pendientes y sus enlaces para restablecer, y deja un aviso `reinvited`. |
| `PUT /v1/me/credential` | `{ key, currentKey? }` | `{ changed }`. Contraseña nueva desde un dispositivo con sesión. Exige `currentKey` (la clave actual de este espacio; si no coincide, `401 invalid_credentials` y cuenta para el bloqueo) o que este dispositivo haya entrado aquí hace 10 minutos o menos; si no, `403 reauthentication_required`. Si cambia, cierra los otros dispositivos de la persona y sus aprobaciones. |

`notices`: `[{ id, kind: 'password_reset' | 'reinvited', createdAt, by: { email, displayName }, thisDevice }]`, de los últimos 90 días. `thisDevice` indica que lo hizo el dispositivo que pregunta.

Bloqueo de inicio de sesión: por correo e IP, desde el 5.º fallo seguido, 30 s que se duplican hasta 64 min, solo para esa IP; por correo desde cualquier IP, desde el 20.º fallo, 60 s que se duplican hasta 15 min como máximo. Más 30 intentos por minuto por IP. Acertar limpia el contador de esa IP y el del correo; restablecer o cambiar la contraseña limpia todos los del correo.

Directorio (`apps/directory`, Worker `gtm-agent-directory`, ver su `README.md`): `POST /v1/lookup`, `/v1/register`, `/v1/unregister`. La búsqueda vacía cuenta como fallo con el mismo modelo de bloqueo (por correo e IP, y tope por correo de 15 minutos).

IPC del escritorio (`identity:*`, solo la ventana de la app): `sign-up` responde `account_exists` si el directorio encuentra espacios con ese correo y esa contraseña; `notices` devuelve `{ notices, passwordStatus: { updated, stale } }`; `dismiss-notices`; `update-old-password` `{ password }` lleva la contraseña actual a los espacios que siguen con la anterior. `sign-in` y `unlock` pueden responder `no_spaces_left` si todos los espacios retiraron a la persona.
