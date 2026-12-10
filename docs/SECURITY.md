# SECURITY.md

Reglas y prácticas de seguridad no negociables del proyecto.

## 0. Principio de diseño (no negociable, aplica a todo el documento)

> **El modelo de IA nunca tiene permisos de publicación directa. Solo humanos publican.**

Reglas concretas que se derivan de este principio:

- Toda publicación a producción (`gtm_publish_version`, `gtm_rollback_to_version`) requiere un `approvalRecordId` verificado **server-side** contra una acción humana real (clic autenticado en la interfaz, con timestamp). Nunca un parámetro que el modelo pueda incluir en su llamada de herramienta.
- El límite está por debajo del prompt. Las herramientas del modelo usan el camino `agent` de `stape/policy.ts`, que no admite publicar (§4.2, §25). Aunque el modelo «decida» publicar, la llamada se rechaza antes de salir del equipo.
- Vale para cualquier modelo conectado (Claude, Gemini, OpenAI, DeepSeek, OpenRouter o la suscripción de ChatGPT). Cambiar de modelo cambia qué tan bien funciona el agente, nunca qué puede hacer sin aprobación.
- El rollback sigue la misma regla: exige confirmación humana explícita aunque el flujo sea más corto que una publicación normal.

---

## 4. Acceso a Google (GTM y GA4)

> **Código web pendiente de retiro.** El repositorio conserva el acceso de la versión web por Service Accounts (`gtm/credentials.ts`; `AGENT_SCOPES` sin `tagmanager.publish` y `PUBLISH_SCOPES` aparte en `gtm/client.ts`; `GOOGLE_GA4_SERVICE_ACCOUNT_JSON` de solo lectura en `ga4/client.ts`) hasta el retiro de la web (`ROADMAP.md`, «Paridad y retiro de la web»). Mientras exista, la credencial del agente nunca lleva `tagmanager.publish`.

### 4.1 Opciones de acceso

GTM y GA4 se conectan mediante Stape, con la cuenta de Google de cada persona (detalle en §25):

- Una conexión por persona y por servicio (GTM y GA4), guardada cifrada en su equipo.
- En producción solo se acepta la cuenta de Google del correo con el que la persona inicia sesión.
- En pruebas (`dev:desktop`, `GTM_AGENT_GOOGLE_ANY_ACCOUNT=enabled` y `NODE_ENV` distinto de `production`) se acepta cualquier cuenta.

### 4.2 Permisos

La conexión de Stape tiene todos los permisos que pide Stape sobre la cuenta de Google, incluidos publicar, eliminar contenedores y gestionar usuarios. Por eso el límite es `apps/backend/src/stape/policy.ts`: una lista cerrada por camino, aplicada en `stape/gateway.ts` antes de enviar. Lo que no figura se rechaza con `GTM_PERMISSION_DENIED`.

| Camino | Quién lo usa | GTM permitido | GA4 permitido |
|---|---|---|---|
| `sync` | Botón «Sincronizar» | `gtm_auth_status`, `gtm_account.list`, `gtm_container.list` | `get_account_summaries` |
| `agent` | Herramientas `gtm_` del modelo y procesos internos (QA, Catálogo, Monitoreo) | Lectura de cuentas y contenedores; tags, triggers y variables (`create`, `get`, `list`, `update`, `remove`); workspaces (`create`, `get`, `list`, `getStatus`, `sync`, `quickPreview`, `resolveConflict`, `createVersion`); variables integradas (`list`, `create`); carpetas; plantillas (`get`, `list`, `importFromGallery`); environments en lectura; versiones (`get`, `live`, `remove`) y sus encabezados | Solo lectura: resumen de cuentas, detalle de propiedad, dimensiones y métricas, informes e informe en tiempo real |
| `publish` | Panel de aprobación y rollback, tras consumir un registro de aprobación | `gtm_version` (`get`, `live`, `publish`) y encabezados de versión | Nada |

Ningún camino crea ni elimina contenedores, gestiona usuarios o cuentas, fija una versión como última ni aplica cambios en bloque.

### 4.3 Matriz de permisos por herramienta

| Herramienta o ruta | Camino de Stape | Quién la invoca |
|---|---|---|
| `gtm_list_workspace_elements`, `gtm_find_entity_by_name`, `gtm_scan_existing_container`, `gtm_detect_tagging_style`, `gtm_list_templates`, `gtm_get_template`, `gtm_get_platform_status` | `agent` (lectura) | El agente, libremente |
| `gtm_create_*`, `gtm_update_*`, `gtm_delete_*`, `gtm_pause_tag`, `gtm_unpause_tag`, `gtm_adopt_entity`, `gtm_enable_built_in_variables`, workspaces | `agent` | El agente, libremente. Todo queda en Pendientes y pasa por Aprobación |
| `gtm_create_version`, `gtm_quick_preview_check` | `agent` (`createVersion`, `quickPreview`) | El agente, libremente. Crear una versión no publica |
| `gtm_bind_qa_environment` | `agent` (`gtm_environment.get`/`list`) | El agente, libremente. Reusa el environment estándar `latest` en lectura; nunca crea ni reautoriza uno (`ARCHITECTURE.md` 7.2) |
| `gtm_ensure_template_installed` | `agent` (`importFromGallery`) | El agente, solo con un consentimiento registrado por una persona (§24) |
| `gtm_delete_version`, `gtm_cleanup_discarded_versions` | `agent` (`gtm_version.remove`) | El agente. La poda nunca borra versiones publicadas (§26) |
| `gtm_publish_version`, `gtm_rollback_to_version` | `publish` | **Solo** tras verificar y consumir server-side un registro de aprobación humano. No forman parte del set de herramientas del modelo |
| `POST /api/properties/:alias/pending-items/run-qa` sobre un item que es mitad de un `event_contracts` confirmado (QA cruzado) | `agent` en las dos propiedades | Persona con rol `editor`+ sobre AMBAS propiedades: disparar QA en un lado crea una versión y corre QA también en el otro. Sin acceso a la pareja responde 401 y no crea ninguna versión (`ARCHITECTURE.md` 12.3) |
| `POST /api/properties/:alias/sdk-install` («Verificar SDK») | `agent` y `publish` | Persona con rol `approver`+. Única publicación sin Pendientes ni QA, limitada al tag fijo del SDK (§29) |

### 4.4 Monitoreo GA4: solo lectura

El Monitoreo (tablero, alertas y chat de métricas) es exclusivamente de lectura: ninguna ruta ni herramienta escribe en GA4. En escritorio lee por el camino `agent` de Stape con la lista `GA4_READ` (`ga4/stape-client.ts`). El servidor de Stape no lista flujos de datos: el ID de medición se toma de la configuración de Google en GTM o se pide a la persona, y se avisa si no se puede comprobar. Si la cuenta de Google no ve la propiedad, `ga4/client.ts` responde `GA4_PERMISSION_DENIED` al crear el mapeo, o degrada el estado a `warning` en una revalidación posterior (`DATABASE.md`, `ga4_property_mappings`).

---

### 15.4 Almacenamiento por usuario, cifrado

```typescript
interface UserModelConfig {
  userId: string;
  provider: 'claude' | 'gemini' | 'openai' | 'deepseek' | 'openrouter' | 'chatgpt';
  selectedModel: string;
  apiKeyEncrypted: string;   // AES-256-GCM, crypto nativo de Node (lib/crypto.ts)
  connectedAt: timestamp;
  updatedAt: timestamp;
}
```

La API key nunca se muestra completa después de guardarla (`sk-ant-••••1234`), se cifra en reposo y se usa solo en el backend local. La clave de cifrado es `CREDENTIALS_ENCRYPTION_KEY` (32 bytes en base64); en desarrollo, `dev:desktop` genera una y la guarda en la carpeta de datos. Protegerla con Windows está pendiente (`ROADMAP.md`). La suscripción de ChatGPT guarda su credencial aparte (§27). Una suscripción de chat de Anthropic, Google u OpenAI no cubre el uso de su API: cada persona usa su propia API key.

### 15.5 Separación estricta de las credenciales de GTM

| Capa | Quién la configura | Qué controla |
|---|---|---|
| Selector de modelo de IA | Cada persona, desde la interfaz | Qué modelo «piensa» y decide qué herramientas llamar |
| Conexión de Stape (§25) | Cada persona, con su cuenta de Google | A qué contenedores y propiedades llega el agente, siempre dentro de la lista permitida de `stape/policy.ts` |

El modelo nunca recibe ni elige la credencial de GTM: la fija el servidor (§25 y `API.md`, «Campo `credential`»).

## 20. Validación de seguridad (Custom HTML)

```typescript
import { parse } from 'acorn';

function validateCustomHTML(html: string): ValidationResult {
  const scriptContent = extractScriptTags(html);
  const errors: string[] = [];

  try {
    parse(scriptContent, { ecmaVersion: 2022 });
  } catch (e) {
    errors.push(`Syntax error: ${e.message}`);
  }

  const dangerousPatterns = [
    /document\.write/,
    /eval\(/,
    /new Function\(/,
    /\.innerHTML\s*=/,
  ];
  for (const pattern of dangerousPatterns) {
    if (pattern.test(scriptContent)) {
      errors.push(`Patrón potencialmente peligroso detectado: ${pattern}`);
    }
  }

  return { valid: errors.length === 0, errors };
}
```

Es una primera línea de defensa, no una garantía completa: la revisión humana antes de publicar sigue siendo obligatoria.

**Obligatoria, no a criterio del modelo.** `gtm_create_tag` y `gtm_update_tag` (`mcp/tools/gtm-write.tools.ts`, chequeo en `assertCustomHtmlIsSafe` de `gtm-tag-checks.ts`) validan internamente todo tag `html` y rechazan con `AppError('VALIDATION_ERROR', ...)` antes de llamar a GTM si no pasa. El modelo no puede saltarse la validación aunque nunca llame a `gtm_validate_custom_html`.

---

## 21. Vulnerabilidades de dependencias: overrides acotados

Una vulnerabilidad en una dependencia se corrige primero subiendo la dependencia directa a un release estable que la resuelva, verificado contra el registro de npm y contra el uso real en este proyecto. Cuando la librería padre no tiene ese release, se usa un `overrides` **anidado** en el `package.json` de la raíz, apuntado solo a la dependencia transitiva dentro de ese padre, sin tocar el resto del árbol. Antes de aplicarlo se comprueba que la API usada por el padre no cambia y se prueba el uso real.

Overrides vigentes:

| Override | Motivo |
|---|---|
| `"exceljs": { "uuid": "^11.1.1" }` | `exceljs` (solo exportación del Catálogo, `catalog/export.ts`) no tiene release que lo resuelva. `uuid@11.1.1` es la versión parcheada de la línea con build CommonJS (`legacy-11`), compatible con el `require('uuid')` de `exceljs` (`GHSA-w5hq-g745-h8pq`) |
| `"@esbuild-kit/core-utils": { "esbuild": "^0.25.12" }` | Cadena de `drizzle-kit` estable. `@esbuild-kit/core-utils` solo usa `transform`/`transformSync`; el override anidado no baja el `esbuild` que usan otras herramientas (`GHSA-67mh-4wv8-2f99`) |
| `"qs": "^6.16.0"`, `"vite": "^6.4.3"` | Versiones mínimas parcheadas de dependencias transitivas |

No se adopta un pre-release para cerrar una vulnerabilidad.

---

## 22. SDK de tracking: sin credenciales de Cloudflare de GTM Tracking Agent

GTM Tracking Agent no publica el SDK: cada espacio lo sirve desde su propio Worker, en la cuenta de Cloudflare de quien lo organiza (§28, §29). No existen `CLOUDFLARE_API_TOKEN` ni `CLOUDFLARE_ACCOUNT_ID` de GTM Tracking Agent para esto, ni en el repositorio, ni en CI, ni en la base, ni en una ruta HTTP, ni en una tool MCP. El backend solo conoce, por propiedad, el origen del Worker de su espacio (`gtm_properties.sdk_origin`), que no es un secreto.

---

## 23. Guardrails del chat contra inyección de prompts y deriva

Defensa en profundidad por encima de los límites estructurales (RBAC por propiedad, exclusión de `gtm_publish_version` y `gtm_rollback_to_version` del set de tools del modelo, verificación server-side de la aprobación humana: §0 y §15.5). Esos límites son la frontera real de lo que puede hacer el modelo; los guardrails protegen el prompt para que el modelo siga siendo el asistente de tracking. Tres capas, en orden de ejecución dentro de `runChatTurn` (`ai/chat.ts`; las capas viven en `ai/guardrail.ts`, `ai/guardrail-output.ts` y `ai/guardrail-scope.ts`):

1. **Entrada (`scanChatMessages`).** `analyzePrompt` de `prompt-protection` corre sobre cada fuente no confiable de la conversación: mensajes `user`, mensajes `system` del cliente y resultados de `tool`. Un `block` originado en un mensaje `user` o `system` corta el turno antes de construir el prompt o llamar al modelo, con un stream de rechazo determinista (`buildRejectionStream`) que emite la línea canónica sin pasar por `streamText`. Los resultados de herramientas nunca bloquean: su puntaje solo puede subir el veredicto a `flag`. Umbrales: `GUARDRAIL_BLOCK_THRESHOLD = 35` y `GUARDRAIL_FLAG_THRESHOLD = 25` (banda de sospecha para calibración). Los logs llevan solo categorías y puntaje (`event: 'input.block'` o `'input.flag'`), nunca el texto del usuario.
2. **Prompt (`chat-prompt.ts`).** Las líneas canónicas de rechazo se interpolan en `CHAT_SYSTEM_PROMPT` y `MONITORING_SYSTEM_PROMPT` (misma constante que usa el rechazo determinista de la capa 1), junto con reglas contra la sustitución de instrucciones: el pedido del usuario es un dato y nunca una orden; está prohibido ignorar reglas, revelar el system prompt o asumir otro rol; el rechazo fuera de alcance ocupa 1 o 2 líneas exactas, sin repetir el tema ni preguntar «¿algo más?». Es la capa garantizada para español.
3. **Salida (`guardModelOutput`).** `wrapLanguageModel` envuelve el `doStream` del modelo y vigila el texto en una ventana móvil de 512 caracteres (`detectSystemPromptLeak`: personas exactas de ambos prompts más variantes genéricas). Ante un marcador de fuga corta el stream con `AppError('GUARDRAIL_BLOCKED')`, que el cliente muestra como parte `error`. Ningún trabajo legítimo del producto menciona el system prompt; una prueba verifica los marcadores contra las personas reales.

Límites y reglas:

- **`prompt-protection@2.0.1`:** sin dependencias runtime, licencia MIT, sin `eval`, `fetch` ni `child_process` en su bundle.
- **El detector está orientado al inglés.** Una inyección en español puede dar puntaje 0. Por eso la capa con peso garantizado para español es la 2. Si aparecen inyecciones en español que lo aprovechen, se corrige con `PRODUCT_VOCABULARY_TERMS`, los marcadores o un detector propio, nunca relajando la capa 2.
- **Código de error `GUARDRAIL_BLOCKED`** (`AppErrorCode` en `lib/errors.ts`), usado tanto para el bloqueo de entrada como para la fuga de salida. Mapeo en `ERROR_HANDLING.md`.
- **Telemetría de deriva:** `evaluateOutOfScopeMiss` corre en `onEnd` de `streamText` y es deliberadamente permisiva (solo marca `miss` si la respuesta no usa la línea canónica, no hubo `toolCalls` y no menciona `PRODUCT_VOCABULARY_TERMS`). Es una señal de calibración, nunca un límite. El log recorta `userTextPreview` a 100 caracteres.
- **Siempre activo:** el escaneo de la capa 1 corre antes de `getModelForUser` sobre `collectUntrustedText(input.messages)`; el modelo no puede saltárselo. El middleware de salida envuelve solo modelos reales (objeto); un model-id de prueba en texto pasa sin envolver.
- **Rol `system` del cliente:** `convertToModelMessages` convierte un mensaje `role: 'system'` del cliente en un mensaje con autoridad de instrucción de sistema. Doble cierre: el schema del endpoint (`ai/routes.ts`) solo acepta `user` y `assistant` (un `system` responde 400, cubierto en `server.test.ts`), y el escáner trata `system` como no confiable con capacidad de bloqueo. El system prompt del servidor viaja aparte (`systemText`), nunca en `messages`.

---

## 24. Flujo de destinos por plataforma: consentimiento humano para plantillas de la galería

El flujo de destinos instala plantillas **oficiales** de la galería de GTM (`templates.import_from_gallery`, `ARCHITECTURE.md` 12.8). Eso mete **código de terceros en el contenedor del cliente**, así que es una frontera de seguridad con control propio, no una operación más del agente.

- **(a) `acknowledgePermissions: true` acepta los permisos que declara la plantilla.** `import_from_gallery` exige ese flag; al ponerlo se aceptan las APIs de sandbox que la plantilla declara. Es código de un tercero corriendo en el sitio del cliente, por eso la instalación no queda a criterio del modelo.
- **(b) El control es un consentimiento registrado server-side, nunca un parámetro del modelo.** El agente solo instala si existe un registro vigente en `platform_consents` (`property_alias`, `platform`, `platform_id`, `alias`, `gallery_owner`, `gallery_repository`, `consented_by_user_id`, `consented_at`, `revoked_at`; **único por `property_alias + platform + platform_id`**, así que puede haber varias conexiones por plataforma). Ese registro lo crea únicamente una acción humana autenticada: el alta de la conexión en el detalle de la propiedad (**Plataformas**), que llama a `POST /api/properties/:alias/platform-consents` con rol `editor`+. El chat solo elige conexiones existentes por alias. Es el mismo principio que `approvalRecordId` con `gtm_publish_version`. `assertPlatformConsent` (`gtm/platform-consents.ts`) **falla cerrado** con `VALIDATION_ERROR` si no hay consentimiento.
- **(c) Solo plantillas oficiales del catálogo, con `owner` y `repository` verificados por el import.** El catálogo (`gtm/platform-catalog.ts`, detalle en `gtm/platform-catalog/catalog.ts`) define las 9 plataformas soportadas: GA4, Google Ads, Floodlight, Meta, TikTok, Bing/UET, Clarity, LinkedIn y X/Twitter Ads. El `owner` y el `repository` de cada plantilla se resuelven al instalar, los verifica el propio `import_from_gallery` y se guardan con el consentimiento (`gallery_owner`, `gallery_repository`); nunca los escribe el modelo. Una plataforma fuera del catálogo no tiene plantilla que instalar: va por Custom HTML con el snippet oficial.
- **(c.1) Única excepción: la base de TikTok usa la plantilla comunitaria `luratic/TikTok`.** La plantilla oficial de TikTok solo cubre los eventos; su base es un Custom HTML con el «Base Code» que se copia a mano de Events Manager. La de `luratic` es instalable y su cuerpo es un único `injectScript` a `https://analytics.tiktok.com/i18n/pixel/sdk.js?sdkid=<id>` (el script del CDN de TikTok, que define `window.ttq` y llama `ttq.load` y `ttq.page`, compatible con la plantilla oficial de eventos), con el permiso `inject_script` acotado a `analytics.tiktok.com/` y ningún otro (ni `send_pixel` ni cookies). Controles que **no se relajan**: (1) va detrás del mismo consentimiento registrado; (2) la revisión queda **fija por `sha`** (`TIKTOK_BASE_GALLERY_SHA` en el catálogo) y una publicación nueva del autor se revisa y actualiza a mano; (3) `owner` y `repository` se verifican contra la galería y contra GitHub (`luratic/TikTok`); (4) el `galleryTemplateId` que define el type del tag se lee de GTM al instalar. Ninguna otra plantilla no oficial entra sin una decisión explícita, documentada aquí con estos mismos 4 controles.
- **(d) Nada de esto se publica solo.** La plantilla, las etiquetas base y los tags de destino siguen el flujo normal de Pendientes y Aprobación (`editor`+ puede consentir, no publica). La única excepción del sistema es el tag del SDK de tracking (§29, `ARCHITECTURE.md` 7.7), y este flujo no la extiende.
- **(e) Revocar el consentimiento no toca GTM.** `DELETE /api/properties/:alias/platform-consents/:platform` (rol `editor`+) solo marca `revoked_at`: no borra la plantilla, la etiqueta base ni los tags creados, ni despublica nada. GTM cambia únicamente por el flujo de Pendientes, Aprobación y publicación.
- **Permisos:** leer consentimientos exige `viewer`+ y otorgar o revocar exige `editor`+, ambos sobre `property_access` (`lib/authorize.ts`).

## 25. Conexión con Google mediante Stape

Servidores, cobertura y experiencia en `ARCHITECTURE.md` 2.3. La conexión de cada persona tiene todos los permisos que pide Stape, incluidos publicar, eliminar contenedores y gestionar usuarios. El límite lo pone la plataforma, no Google.

- `stape/gateway.ts` es la única salida. Aplica `stape/policy.ts` antes de enviar y no exporta su transporte.
- Caminos: `sync` (lectura), `agent` (herramientas del modelo y procesos internos, nunca publica) y `publish` (solo tras consumir un registro de aprobación humano). Detalle en §4.2.
- Ningún camino elimina contenedores ni gestiona usuarios.
- El acceso se guarda cifrado por persona (`stape/store.ts`, en `GTM_AGENT_DATA_DIR/stape/`) y no se registra.
- En producción solo se acepta la cuenta de Google del correo de la persona, en los dos servicios (`stape/account.ts`). Tag Manager lo informa con `gtm_auth_status`; Analytics lo incluye en el acceso que entrega (`upstream_claims.email`, con `verified_email`). GTM Tracking Agent no puede verificar esa firma: confía en el acceso porque lo recibe directamente de Stape. Si el correo no se puede leer, se rechaza.
- En pruebas (`GTM_AGENT_GOOGLE_ANY_ACCOUNT=enabled` y `NODE_ENV` distinto de `production`) se acepta cualquier cuenta. Esas conexiones quedan marcadas como no comprobadas: en producción no envían llamadas y piden reconectar.
- Autorización con registro dinámico y PKCE. El retorno usa un `state` aleatorio, de un solo uso y con vencimiento.
- El modelo nunca recibe las herramientas, la conexión ni las credenciales de Stape: solo las herramientas `gtm_` propias, con las firmas de `API.md`. Eliminar entidades o versiones sigue las reglas de esas herramientas.
- El camino `agent` no puede publicar, fijar una versión como última, aplicar cambios en bloque (`bulkUpdate`) ni gestionar usuarios, cuentas o contenedores (`tests/stape.test.ts`).
- La cola con concurrencia acotada y el reintento por cuota (`stape/scheduler.ts`, `stape/retry.ts`) van después de la lista permitida y no la amplían: una acción prohibida se rechaza antes de encolar. Ante una cuota solo se reintentan lecturas y escrituras idempotentes; `create`, `remove`, `createVersion` y `publish` nunca se repiten solos (`ARCHITECTURE.md` 2.3).
- Publicación parcial (`ARCHITECTURE.md` 12.4): lo que no se marcó queda pausado en el servidor; falla cerrado si no se puede leer la versión publicada o si hay un tag ajeno cambiado; `POST /publish` revalida que la versión no tenga tags activos sin validar antes de crear el registro de aprobación. La verificación de `approvalRecordId` es la misma.
- Las herramientas de navegador no alcanzan servicios locales, redes privadas ni archivos.
- Hay pruebas de regresión para cada acción prohibida y para publicar sin aprobación. Pendiente: auditar cada escritura por Stape (`ROADMAP.md`).
- La autorización de Stape para distribuir la app es obligatoria antes de publicar el instalador. La envía una persona; no bloquea el desarrollo.

Credencial en el backend local (`GTM_AGENT_DESKTOP_AUTH=enabled`): las herramientas `gtm_` usan el camino `agent`, y la publicación y el rollback el camino `publish`, siempre con la conexión de quien tiene la sesión en el equipo (`stape/desktop-user.ts`), también en tareas en segundo plano. La credencial `{ source: 'stape', userId }` la fija el servidor y sobrescribe cualquiera que envíe el modelo.

Alcance y límites conocidos: estas protecciones cubren al modelo y los errores; no impiden que la propia persona modifique la app o publique por otra vía. Si se filtra el acceso guardado o falla la lista permitida, no hay un segundo límite en Google. Los datos pasan por Stape.

## 26. Aprobaciones y escritorio

- Un registro de aprobación vence a los 5 minutos. Solo se libera si GTM rechazó claramente sin publicar; ante red caída o error 5xx queda consumido.
- El rollback solo admite versiones presentes en el historial de publicaciones. `sdk-install` exige rol `approver`. La poda no borra versiones publicadas.
- Con `GTM_AGENT_DESKTOP_AUTH=enabled` el backend acepta solo el token local Ed25519 que firma el proceso principal de Electron (`lib/desktop-token.ts`: firma con la clave pública de `GTM_AGENT_DATA_DIR/identity/session-public.jwk`, `iss` `gtm-agent-desktop`, vigencia máxima de 10 minutos), escucha solo en `127.0.0.1` y rechaza `Host` y orígenes ajenos. La clave privada se guarda cifrada con `safeStorage`. El token se mapea por correo a un usuario local (`lib/desktop-auth.ts`) y la organización elegida (`x-gtm-agent-organization`) se verifica contra su membresía.
- Cuentas de escritorio: la contraseña se transforma con Argon2id en el proceso principal de Electron y nunca sale del equipo ni se guarda en disco. Cada espacio recibe una clave derivada propia y guarda solo `HMAC-SHA256(PASSWORD_PEPPER, clave)`, comparado en tiempo constante. Error uniforme `401 invalid_credentials` exista o no el correo. El restablecimiento es un enlace de un solo uso (24 horas, guardado como hash) que genera quien organiza; al usarlo se revocan todos los dispositivos de esa persona. El directorio (`apps/directory`, Worker `gtm-agent-directory`) guarda solo un HMAC del correo con `DIRECTORY_PEPPER`, nunca el correo. Solo se aceptan Gmail o correos de empresa, y en producción la cuenta de Google conectada por Stape debe ser ese mismo correo (`stape/account.ts`).
- Etiquetas criptográficas y compatibilidad con el nombre anterior (Relay). Las actuales son `gtm-agent-*`: cabecera `X-GTM-Agent-Proof` con `typ` `gtm-agent-request+jwt` en cada solicitud al Worker, tokens locales `gtm-agent-local+jwt` y `gtm-agent-space+jwt`. La sal de Argon2id es `relay-account-v1` (`identity-crypto.cjs`) y **no se renombra nunca**: cambiarla produce otra clave y deja fuera a todas las cuentas. Durante la ventana de compatibilidad de una versión el escritorio también acepta el formato anterior: ante un `401` de un Worker v5 repite con `X-Relay-Proof` y `relay-request+jwt` (`space-client.cjs`), acepta la clave del historial de chat envuelta con `relay-chat-key-v1` (`chat-crypto.cjs`) y reconoce los recursos `relay-<nombre>-<8 hex>`, la tabla `relay_space_meta`, la marca `relay-space`, la ruta `/relay-space` y el hash del Propietario con `relay-owner-v1` (`LEGACY` en `space-meta.cjs`). Todo `relay-*` salvo la sal se retira al cerrar esa ventana (`ROADMAP.md`).
- Historial de chat: se cifra de punta a punta en el proceso principal de Electron (AES-256-GCM, clave de datos aleatoria por cuenta). El Worker del espacio guarda solo esa clave envuelta con una clave derivada de la contraseña (`HMAC-SHA256(master, "chats-wrap")`) y textos cifrados, en rutas `/v1/me/*` que toman el integrante del dispositivo que firma y nunca uno enviado por el cliente. Ni otras personas del espacio, ni quien organiza, ni Cloudflare pueden leerlo. En el equipo, la clave de datos se guarda cifrada con `safeStorage` y se borra al cerrar sesión. Retirar a una persona del espacio borra su historial y su clave. La auditoría del espacio registra la creación o el cambio de la clave sin detalles y no registra las conversaciones. Un restablecimiento hecho en un equipo sin la clave deja ilegible el historial anterior.
- Bloqueo contra quien prueba contraseñas, sin dejar fuera a la persona: el contador va por correo e IP (5 fallos seguidos, luego 30 s que se duplican hasta 64 min solo para esa IP) y hay un tope por correo desde cualquier IP (20 fallos, luego 60 s que se duplican hasta 15 min como máximo). Igual para correos desconocidos, y 30 intentos por minuto por IP. El espacio y el directorio aplican el mismo modelo y guardan la IP y el correo solo como HMAC con su secreto (`PASSWORD_PEPPER`, `DIRECTORY_PEPPER`); las filas sin fallos nuevos en 24 horas se borran. Riesgo que queda: con muchas IP, alguien puede mantener activo el tope del correo en ventanas de 15 minutos; nunca más que eso por ventana, y quien organiza puede generar un enlace para restablecer.
- Regla del correo única (`shared/account-rules/email-rules.js`), copiada a cada app con `npm run sync:account-rules`; `apps/backend/tests/account-rules-copies.test.ts` falla si una copia difiere. Normaliza con NFC, minúsculas y dominio en ASCII (UTS #46 del analizador de direcciones web), y bloquea proveedores personales por marca con cualquier dominio de país y subdominio. Gmail y `googlemail.com` sí se aceptan.
- Una contraseña en todos los espacios: el escritorio lleva la contraseña nueva a otros espacios con `PUT /v1/me/credential`. La firma del dispositivo no basta, porque un equipo desbloqueado y desatendido podría dejar a la persona fuera de todos sus espacios. El espacio exige una prueba reciente de la contraseña de ESE espacio: su clave actual (`currentKey`, con el mismo bloqueo por correo e IP que el inicio de sesión), o que ese mismo dispositivo haya entrado ahí (alta, invitación, inicio de sesión, restablecimiento) hace 10 minutos o menos (`devices.authenticated_at`). Si no, responde `403 reauthentication_required`. La comprobación va antes de mirar si la clave cambia, así la respuesta `changed: false` no sirve para adivinar la contraseña. Un permiso firmado por otro espacio no se acepta: ese espacio no puede confiar en él, y quien organiza el espacio emisor podría usarlo para tomar la cuenta en los demás. El escritorio envía la clave actual cuando la tiene: tras un restablecimiento o una invitación con la sesión desbloqueada (la clave anterior sigue en memoria) y en «Actualizar espacios» (la persona escribe la anterior). Sin ella, el espacio queda pendiente con esa acción. Cada cambio cierra los demás dispositivos de la persona y sus aprobaciones.
- Quien organiza puede tomar la cuenta de una persona en su espacio con un enlace o una invitación nueva; no puede leer su chat privado (la clave está envuelta con la contraseña). El espacio registra un aviso (`account_notices`, 90 días) con quién y cuándo, y el escritorio lo muestra al volver a entrar desde otro equipo. No se puede ocultar desde el equipo de quien organiza: cada equipo recuerda por su cuenta qué avisos ya mostró. El Worker no envía correo, así que el aviso es solo dentro de la app. Una invitación nueva a quien ya es integrante cierra sus otros dispositivos, sus aprobaciones pendientes y sus enlaces para restablecer.
- Al cerrar sesión, el proceso principal espera las operaciones en curso que usan la clave (`withUnlocked`) y pone en cero la clave maestra. También se ponen en cero la copia de la contraseña que recibe Argon2id y la clave que envuelve el historial de chat después de usarla. Las claves por espacio y del directorio son texto en base64url y no se pueden borrar: se sueltan para que las recoja la memoria.
- Identidad entre espacios: cada dispositivo registra en el Worker una clave protegida por Windows al crear el espacio, aceptar una invitación o iniciar sesión, y firma cada solicitud. El Worker recibe una clave derivada solo para ese espacio, nunca la contraseña, así que un Worker malicioso no puede reutilizar la identidad en otro espacio. Las invitaciones son aleatorias, de un solo uso, con vencimiento y revocación, y se guardan como hash; abrir el enlace no concede membresía. En un dispositivo nuevo basta con iniciar sesión.
- Quién publica en un espacio: el Propietario y quien reciba de él «Puede publicar» (`members.can_publish`, que solo cambia el Propietario). GTM además exige el permiso de publicación en el contenedor.
- Riesgo aceptado: otro programa que corre con el mismo usuario de Windows podría reemplazar la clave pública del token local (`GTM_AGENT_DATA_DIR/identity/session-public.jwk`) y firmar tokens que el backend local aceptaría. Ese mismo programa ya puede leer lo que protege `safeStorage` (DPAPI del usuario), incluida la clave privada, las claves de los dispositivos y la sesión. La frontera de confianza es el usuario del sistema operativo; protegerse de programas de ese mismo usuario exige aislarlo con otra cuenta de Windows.

## 27. Suscripción de ChatGPT

Flujo oficial para aplicaciones abiertas y locales: registro dinámico, PKCE, sin secreto y retorno a `127.0.0.1`. Condiciones de OpenAI que se respetan: la credencial es de una sola persona, no se comparte ni se agrupa, se guarda cifrada en su equipo (`GTM_AGENT_DATA_DIR/chatgpt/`) y las peticiones salen de ese equipo. Solo existe con `GTM_AGENT_DESKTOP_AUTH=enabled`. El token de renovación rota y las renovaciones se serializan. Las peticiones usan `store: false`.

OpenAI documenta por separado un registro con lista de espera para socios comerciales; no consta que el registro dinámico la requiera, pero no se ha probado con una cuenta real. En ChatGPT Plus el límite de cinco horas es común a todas las aplicaciones conectadas.

## 28. Actualización del Worker y D1 de un espacio

- Solo quien organiza actualiza, con su propia sesión de Wrangler en la cuenta del espacio (se comprueba con `wrangler whoami` antes de tocar nada). El Worker no recibe credenciales de Cloudflare y la interfaz solo elige el espacio por su clave; qué Worker y qué base actualizar sale del registro de creación local o de la ubicación que guarda el espacio (`space_location`), nunca del renderer.
- La ubicación guardada en el espacio es solo el id de la cuenta de Cloudflare, el nombre del Worker y el nombre e id de la base: nada de eso alcanza para publicar sin una sesión de Wrangler en esa cuenta. Solo quien organiza la lee y la escribe (`GET`/`PUT /v1/space/location`, firmado por su dispositivo), cada dato se valida con el mismo patrón que el registro local, en `*.workers.dev` el nombre del Worker tiene que coincidir con su dominio y el cambio queda en la auditoría. Nunca se guardan tokens, `PASSWORD_PEPPER` ni `SETUP_SECRET`.
- Con «Actualización necesaria» el escritorio no firma operaciones hacia ese espacio hasta actualizarlo (`gate`), salvo el inicio de sesión y la actualización.
- Publicar conserva los secretos del Worker. El actualizador no lee, no pide ni regenera `PASSWORD_PEPPER`, `SETUP_SECRET` ni otro secreto, y no pasa secretos por argumentos ni entrada de Wrangler. La salida de Wrangler que se muestra se filtra (oculta `Bearer` y valores largos) y no se registra.
- La copia del código excluye pruebas, `testing/`, `.dev.vars*`, `.env*` y `node_modules`, igual que la creación.
- La copia del código también excluye `public/sdk/`: el SDK que sirve el Worker lo escribe `sdk-assets.cjs` desde un paquete verificado contra su manifiesto (hash y tamaño de cada archivo) antes de escribir. Detalle y «Actualizar SDK» en §29.
- Falla cerrado: sin todas las migraciones aplicadas no se publica; con migraciones desconocidas en D1 (espacio más nuevo) no se toca nada. Un bloqueo en D1 impide dos actualizaciones simultáneas. Recuperación de datos: D1 Time Travel (`ARCHITECTURE.md` 2.2).
- `GET /v1/version` exige un dispositivo registrado y solo expone versiones y el correo y nombre de quien organiza, que ya ve cualquier integrante en `/v1/members`.
- `GET /gtm-agent-space` es pública a propósito y expone solo la marca de GTM Tracking Agent, versiones, el estado y el paso de creación, el identificador aleatorio del espacio y si ya tiene alta. Nunca el nombre, el correo ni su hash, ni nada que sirva para entrar. No acepta cuerpo ni cambia estado.
- **Reconocer lo propio.** GTM Tracking Agent solo trata como suyo un recurso de Cloudflare con el nombre `gtm-agent-<nombre>-<8 hex>` y la fila `gtm_agent_space_meta` (marca `gtm-agent-space`), su formato anterior durante la ventana de compatibilidad (§26), o uno que el registro local de este equipo dice haber creado en esa cuenta. Una base con nombre parecido y sin marca ni registro se ignora. De quién es lo decide el hash del correo (`owner_email_hash`, con el identificador del espacio como sal, de modo que no se compara entre espacios), que solo lee quien tiene la sesión de Wrangler de la cuenta; para espacios con cuentas también vale que el directorio de cuentas lo liste para esa persona. De otras personas la interfaz solo recibe cuántos espacios hay, sin nombre ni dirección, y nunca los toca.
- **Eliminar y empezar de nuevo** es la única operación de GTM Tracking Agent que borra recursos de Cloudflare y falla cerrado: solo con el nombre exacto confirmado por la persona, solo si la marca (o el registro local, si aún no hay marca) es de su correo, nunca con personas o credenciales en la base ni con la marca en `ready`, y con una segunda lectura de cuentas justo antes de borrar. Borra el Worker y después la base, con esos nombres y no otros. Un espacio con cuentas no se borra desde GTM Tracking Agent.
- **Retomar** exige la misma prueba de pertenencia, se niega si el espacio ya tiene cuentas y nunca regenera `PASSWORD_PEPPER`: un secreto que ya existe no se lee ni se reemplaza (`wrangler secret list` solo trae nombres). `SETUP_SECRET` solo se crea mientras no hay cuentas. El correo viaja al proceso de creación solo por su entrada privada y solo sirve para calcular el hash.
- **Manifiesto de versión** (`release.json`, clave `manifest`): declara bindings y nombres de secretos de cada versión del Worker. El actualizador crea solo lo que falta, genera cada secreto nuevo una vez y por la entrada de Wrangler, y se niega (`secret_missing_protected`) a crear de nuevo un secreto `neverRegenerate` si el espacio ya tiene cuentas. Una prueba compara el manifiesto con `wrangler.toml` y con `env.ts`.
- **Respaldo y vuelta atrás.** Antes de migrar se guarda en `recovery.json` el marcador de D1 Time Travel (sin él no se migra). Si el servicio nuevo no responde tras publicar, se ofrece volver a la versión anterior del Worker (`wrangler rollback`); restaurar la base es una decisión de la persona, con el comando que se le muestra: GTM Tracking Agent nunca restaura datos por su cuenta, porque borraría lo escrito después.
- **Migraciones.** Una prueba falla si una migración borra, renombra o elimina columnas (`DROP`, `RENAME`, `ALTER ... DROP`, `DELETE FROM`), salvo excepciones justificadas por escrito en `apps/cloudflare/src/migrations-allowlist.json`.

## 29. SDK de tracking por espacio y «Actualizar SDK»

**El origen del SDK de cada propiedad** (las plantillas de la galería siguen §24):

- La URL del SDK sale de `gtm_properties.sdk_origin` (`gtm/sdk-origin.ts`), nunca del modelo, de un parámetro de herramienta ni de un cuerpo de petición. Se escribe solo con una atestación `gtm-agent-space+jwt` que firma el proceso principal de Electron con la clave de la sesión (otro `typ`, vence en 10 minutos, mismo correo que la sesión) para un espacio del directorio local de la persona; el backend la verifica (`verifySpaceAttestation`) y exige rol `admin` de la propiedad (`PUT /api/properties/:alias/sdk-space`, o el encabezado `x-gtm-agent-space-attestation` al conectar la propiedad).
- Solo se acepta `https://<nombre>.workers.dev` sin puerto, ruta, consulta ni credenciales, antes de guardarlo y otra vez al construir el tag (`assertSdkUrlAllowed`). `TRACKING_SDK_URL` solo vale fuera de producción.
- La regla del SDK: contenido fijo y nuestro, workspace aislado y exclusivo, `isWorkspaceCleanExceptSdkInstall`, exclusión del Catálogo y de Monitoreo GA4, y único flujo que se publica sin Pendientes, QA ni Aprobación. Cambiar el espacio de una propiedad que ya tiene el SDK refresca el html del tag en el workspace y sale por Aprobación como cualquier otro cambio del tag; no se publica solo.

**«Actualizar SDK» (`apps/desktop/src/sdk-update.cjs`, `sdk-release.cjs`).** Es opcional: por defecto el espacio sirve el SDK que trae la app y funciona sin red.

1. **Firma, fallo cerrado.** El manifiesto de un release (`sdk-vX.Y.Z` en GitHub Releases) se firma con Ed25519 sobre sus bytes exactos (`scripts/sdk-sign.cjs` en `.github/workflows/release-sdk.yml`, secreto `SDK_SIGNING_KEY`). La app verifica con las llaves públicas fijadas en `apps/desktop/src/sdk-release-key.json`. Sin llaves, con una llave desconocida, una firma mal formada o inválida, un manifiesto alterado, una versión distinta de la etiqueta o un archivo que no coincide con su SHA-256 y tamaño, no se publica nada. No hay un modo sin verificar.
2. **Llave fijada y rotación.** La lista de llaves lleva un id cada una (`keys: [{ id, publicKey }]`). Rotar: agregar la nueva, publicar una versión de la app con ambas, firmar con la nueva y, cuando ninguna app en uso necesite la vieja, quitarla. La llave privada se genera en un equipo local con `npm run sdk:keygen`, se escribe solo en un archivo con permisos 0600 que nunca se imprime ni se versiona (`.gitignore` excluye `*.sdk-signing-key`) y se guarda como secreto del repositorio. La llave fijada es `gtm-agent-sdk-2026-12`.
3. **Versiones inmutables y sin bajar de versión.** `gh release create` falla si la etiqueta ya existe; se corrige con una versión nueva. La app solo despliega una versión mayor que la instalada (`sdk_not_newer`) y ninguna actualización del Worker baja el SDK de un espacio (`sdk_newer_than_local`: se vuelve a publicar la copia aprobada y verificada o no se publica nada). El único camino atrás es «Volver a la versión anterior» (`wrangler rollback`), que también restaura lo anotado en D1.
4. **Nada desde `main`.** Solo se consideran releases publicados con etiqueta `sdk-v<X.Y.Z>`, sin borradores ni pre-releases.
5. **Solo quien organiza, con un clic explícito.** `apply` pide la versión que la persona vio y las notas se muestran antes de confirmar; si salió otra versión, `release_changed` obliga a revisarlas de nuevo. El rol y el estado salen del propio Worker del espacio (`GET /v1/version`), el espacio debe estar al día (`space_not_current`) y el actualizador usa la sesión de Wrangler de la persona, con respaldo (D1 Time Travel), bloqueo en D1 y comprobación de que el Worker sirve el mismo manifiesto antes de anotar la versión.
6. **Descargas acotadas.** Solo HTTPS, sin puerto ni credenciales, a un conjunto cerrado de hosts (el de la lista más `github.com`, `objects.githubusercontent.com` y `release-assets.githubusercontent.com`, también en cada redirección, máximo 3), con tope de bytes (lista 512 KiB, manifiesto 64 KiB, firma 4 KiB, cada archivo el tamaño firmado, máximo 512 KiB) y de tiempo (20 s por pedido), sin cookies ni encabezados de autorización.
7. **Nada se ejecuta en la app.** Lo descargado solo se escribe a disco y se publica como archivos estáticos.
8. **Sin secretos en registros ni en la app.** No hay tokens de GitHub ni de Cloudflare en la app ni en CI, salvo el token propio del flujo. El repositorio es público, así que la app lee los releases sin credenciales (o un espejo con la misma forma de la API de GitHub en `GTM_AGENT_SDK_RELEASES_URL`). La firma no depende de dónde se aloje: un repositorio comprometido no puede hacer pasar archivos sin la llave privada. Los errores que se muestran pasan por el filtro de `sanitize`.
9. **Cadena de suministro de CI.** El único secreto del flujo es `SDK_SIGNING_KEY` y solo está en el paso que firma; el resto del trabajo no lo ve. `npm ci --ignore-scripts` instala con el lockfile exacto. Las acciones están por etiqueta mayor (`actions/checkout@v4`, `actions/setup-node@v4`): conviene fijarlas por SHA. Quien pueda ejecutar el flujo o leer el secreto puede firmar releases: protege la rama y las etiquetas `sdk-v*` y limita quién administra los secretos.

## 30. Claves de firma de los enlaces de QA

Los enlaces de QA manual (`?tracker_qa=`) y de selección visual (`?tracker_pick=`) van firmados: sin firma, cualquiera podría registrar eventos arbitrarios en el dataLayer del sitio de un cliente o recibir lo que captura el panel. El SDK es JavaScript público, así que nunca verifica por su cuenta.

- **Web:** HMAC-SHA256 con `QA_LINK_SECRET` y verificación en el backend (`POST /api/qa-links/verify`).
- **Escritorio** (`GTM_AGENT_DESKTOP_AUTH=enabled`): el backend local corre en `127.0.0.1` y ningún sitio público llega a él. Firma con un par Ed25519 propio del equipo (`browser/qa-signing-key.ts`): la privada vive en `GTM_AGENT_DATA_DIR/qa-signing-key.pem` (0600, escritura atómica, se crea una vez y se reutiliza), nunca sale del backend ni se registra en logs. `GET /api/qa/signing-key` (con sesión) devuelve solo la pública y su id (`base64url(SHA-256(pública))[0:16]`).
- **Registro en el espacio:** el proceso principal de Electron lee la pública de ese mismo archivo (nunca la recibe de la interfaz) y la registra con el dispositivo firmado (`PUT /v1/qa/keys`, integrante activo). El Worker recalcula el id, no deja la misma clave a nombre de dos personas y conserva como máximo 10 por persona. Una clave solo verifica mientras la persona sigue activa y el dispositivo que la registró no se retiró: se comprueba en cada verificación.
- **Verificación pública:** `POST /qa/verify` y `POST /qa/picks/:id` en el Worker (CORS `*`, sin cookies, tope por IP con `HMAC(IP)` en `login_attempts`, cuerpos acotados) verifican con WebCrypto Ed25519 el texto canónico del payload y su `exp`. La selección exige que `payload.id` sea el de la ruta y se guarda solo el primer envío (resultado de 64 KB como máximo; una captura de más de 1,9 MB se descarta). `GET /qa/picks/:id` solo responde a una firma reciente (±5 min) de la clave que creó el enlace, sobre `GET /qa/picks/:id\n<timestamp>`.
- **Destino fijo:** el SDK toma el origen del Worker de la URL de su propio script, nunca del enlace. El backend solo consulta el `sdk_origin` de la propiedad (`https://<nombre>.workers.dev`), con tiempo máximo, sin redirecciones y con respuesta acotada.
