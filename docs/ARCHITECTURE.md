# ARCHITECTURE.md

Arquitectura y diseño técnico de GTM Tracking Agent (repositorio `williamslml/gtm-tracking-agent`). Describe el sistema actual. El trabajo pendiente está en `ROADMAP.md`.

## 2. Arquitectura general

GTM Tracking Agent es una app de escritorio para Windows. Electron (`apps/desktop`) inicia en `127.0.0.1` un backend local Fastify (`apps/backend`, con el servidor MCP de herramientas `gtm_` y `browser_`) y la interfaz Next.js (`apps/frontend`). Los datos compartidos de cada espacio de trabajo viven en un Worker y una D1 de Cloudflare (`apps/cloudflare`) en la cuenta de quien organiza el espacio. Un directorio mínimo de cuentas (`apps/directory`, Worker `gtm-agent-directory`) indica en qué espacios está un correo sin guardarlo. GTM y GA4 se usan mediante los servidores MCP de Stape con la cuenta de Google de cada persona. El SDK de tracking (`sdk/`) lo sirve el Worker de cada espacio.

> **Código de la versión web.** El repositorio todavía contiene el código de una versión web anterior (Better Auth, Service Accounts de Google, Inngest, Resend, Docker) hasta su retiro (`ROADMAP.md`, «Paridad y retiro de la web»). Este documento no la describe.

### 2.1 Diagrama de arquitectura

```mermaid
flowchart TD
    E["Electron (apps/desktop)<br/>sesión, safeStorage, Wrangler, actualizaciones"]
    UI["Interfaz Next.js (apps/frontend)"]
    BE["Backend local Fastify (apps/backend)<br/>chat, servidor MCP, cola local, QA"]
    DB[("SQLite local<br/>(Drizzle ORM)")]
    ST["Stape MCP<br/>GTM y GA4"]
    BR["Playwright<br/>sitio del cliente"]
    AI["Vercel AI SDK<br/>Claude, Gemini, OpenAI, DeepSeek, ChatGPT"]
    W["Worker y D1 del espacio<br/>(Cloudflare de quien organiza)<br/>cuentas, datos compartidos, /sdk/v1/"]
    DIR["Directorio de cuentas<br/>gtm-agent-directory"]
    REL["GitHub Releases<br/>lanzamientos firmados del SDK"]

    E --> UI
    E --> BE
    E --> W
    E --> DIR
    E --> REL
    UI -- token Ed25519 local --> BE
    BE --> DB
    BE --> ST
    BE --> BR
    BE --> AI
```

### 2.2 Escritorio

| Pieza | Implementación |
|---|---|
| Contenedor | Electron (`apps/desktop/`), que inicia backend e interfaz en `127.0.0.1` |
| Identidad | Cuentas propias con correo y contraseña guardadas en el Worker y la D1 de cada espacio (migración `0002_accounts`). Argon2id en el proceso principal de Electron y solo un HMAC con `PASSWORD_PEPPER` en el Worker. El backend acepta un token local Ed25519 firmado por Electron (`GTM_AGENT_DESKTOP_AUTH=enabled`, `lib/desktop-token.ts`, `lib/desktop-auth.ts`). Detalle en 13 |
| Acceso a GTM y GA4 | Conexión de Stape de cada persona, siempre por `stape/gateway.ts` y la lista permitida de `stape/policy.ts` (`SECURITY.md` §25) |
| Cola de trabajos | Cola local persistente en `GTM_AGENT_DATA_DIR/jobs/queue.json` (`jobs/local-scheduler.ts`) para QA, validación y recolección de GA4 |
| Datos compartidos | Worker y D1 por espacio en la cuenta Cloudflare de quien organiza (`apps/cloudflare/`); SQLite local por persona, que nunca se comparte como archivo |
| Modelo de IA | API key de la persona o su suscripción de ChatGPT (`SECURITY.md` §27) |
| Historial del chat | `localStorage` más copia sincronizada entre los equipos de la persona, cifrada de punta a punta en el Worker de un espacio |

**Historial de chat privado.** Cada cuenta tiene una clave de datos aleatoria de 32 bytes que solo existe en el proceso principal de Electron (`apps/desktop/src/chat-*.cjs`). En el Worker se guarda envuelta con AES-256-GCM usando `HMAC-SHA256(master, "chats-wrap")`, donde `master` es la salida de Argon2id de la contraseña. En el equipo se guarda cifrada con `safeStorage` para sincronizar tras reiniciar sin pedir la contraseña, y se borra al cerrar sesión. Cada conversación se comprime con gzip y se cifra con AES-256-GCM (nonce aleatorio de 12 bytes, el identificador de la conversación como dato autenticado). El Worker guarda solo la clave envuelta (`member_keys`) y textos cifrados (`private_chats`, máximo 512 KiB por conversación), en rutas `/v1/me/*` que usan siempre el integrante del dispositivo que firma (migración `0003_private_chats`).

- **Dónde se guarda:** en un solo espacio de la cuenta. Primero el que ya tiene la clave (empezando por el que recuerda la copia local). Si ninguno la tiene, el espacio donde la persona organiza y, si no organiza ninguno, el de alta más antigua en la lista local. La búsqueda de la clave existente evita que dos equipos usen espacios distintos. Si la persona sale de ese espacio o la retiran, su historial y su clave se borran de ahí y se empieza de nuevo en otro con lo que tenga cada equipo.
- **Conflictos:** gana la versión más nueva (`max(updatedAt, changedAt)`, con `changedAt` para renombrar y reabrir). Una eliminación queda como marca y gana los empates. El cursor `since` lo asigna el Worker y crece por integrante. Si cambia la clave o el espacio (`syncId`), la interfaz vuelve a pedir todo y a subir lo suyo.
- **Restablecer la contraseña:** si el equipo que la restablece conserva la clave, la vuelve a envolver con la nueva y no se pierde nada. Si no, crea otra, se descarta el historial cifrado con la anterior y se avisa una vez. Lo que esté en cada equipo se vuelve a subir.
- **Interfaz:** `lib/chat-sync.ts` sincroniza al iniciar, al volver a la ventana, cada 3 minutos y poco después de cada cambio, con los pendientes en `localStorage`. Sin red se guarda solo en el equipo y aparece «No se pudo sincronizar tu historial. Se guardó en este equipo.» con «Reintentar».

**Actualización de espacios.** Cada espacio tiene su Worker y su D1 en la cuenta Cloudflare de quien lo organiza, así que una versión nueva de la app no los actualiza sola.

- **Versión:** `apps/cloudflare/src/release.json` define `workerVersion` (sube en cada versión que cambie el Worker o sus migraciones) y `schemaVersion` (número de la última migración; una prueba exige que coincida con `migrations/`). Versión actual: Worker 7, esquema 10. El Worker la informa en `GET /v1/version` (`API.md` §10). Un Worker sin esa ruta cuenta como versión 1.
- **Ventana de compatibilidad de una versión:** el escritorio funciona con un Worker de su versión o de la anterior, y el Worker atiende al escritorio de su versión o de la anterior. `apps/desktop/src/space-version.cjs` devuelve `current`, `update_available`, `update_required` (el Worker está dos o más versiones atrás, o le faltan migraciones), `app_update_available` o `app_update_required` (el espacio es más nuevo que esta app). Solo los estados `*_required` bloquean, con un mensaje que dice qué hacer.
- **Migraciones solo aditivas** (tablas, columnas con valor por defecto o nulas, índices). El Worker anterior tiene que seguir funcionando con el esquema nuevo, porque las migraciones se aplican antes de publicar el código y, si publicar falla, sigue atendiendo el anterior. Borrar o renombrar se hace en dos pasos: una versión deja de usar lo que se quitará y una posterior, cuando ninguna versión admitida lo usa, lo borra.
- **Cuándo se comprueba:** al abrir un espacio en el escritorio (`components/space-update-notice.tsx`), nunca en segundo plano. Quien organiza ve «Actualizar» y puede activar «Actualizar automáticamente al abrir el espacio» (por defecto se pregunta, porque actualizar toca su cuenta de Cloudflare y puede tardar minutos). El modo automático hace un solo intento al abrir y se detiene tras un fallo hasta que la persona reintente a mano. El resto ve quién debe actualizar y «Copiar mensaje» con el texto para pedírselo.
- **Quién puede:** quien organiza, desde cualquier computador con su sesión de GTM Tracking Agent y una sesión de Wrangler con acceso a la cuenta de Cloudflare del espacio. Qué Worker y qué base actualizar sale del registro de la creación (`%LOCALAPPDATA%\GTM Tracking Agent\spaces\<carpeta>\recovery.json`) o, si este computador no lo tiene, de la ubicación que guarda el propio espacio (`space_location`, migración `0006`, `GET /v1/space/location`, solo quien organiza): la cuenta, el Worker, la base y su ID, nunca secretos. Sin ninguna de las dos se responde `not_on_this_computer`. No se adivinan nombres de recursos, y en `*.workers.dev` el Worker rechaza una ubicación cuyo nombre no coincide con su dominio.
- **Bloqueo de uso:** con `update_required` o `app_update_required`, las operaciones del espacio (`space:run`, `space-service.cjs`) responden `space_update_required` o `app_update_required` sin llegar al Worker (`gate` en `space-update.cjs`, estado reutilizado 5 minutos). El inicio de sesión y la propia actualización no se bloquean, y si no se puede leer la versión no se bloquea.
- **Pasos (`apps/desktop/src/space-update.cjs`):** comprobar que la sesión de Wrangler tiene la cuenta del espacio; copiar el código nuevo a una carpeta aparte con el mismo `wrangler.toml`; tomar el bloqueo; listar `d1_migrations`; aplicar las pendientes con `wrangler d1 migrations apply --remote`; volver a listar y exigir que no quede ninguna; solo entonces `wrangler deploy`; liberar el bloqueo; reemplazar la carpeta del espacio y anotar la versión en `recovery.json`; y comprobar con `GET /v1/version`. Si D1 tiene migraciones que esta app no conoce, o falta una intermedia, no se toca nada.
- **Bloqueo:** tabla `gtm_agent_update_lock` en la D1 del espacio (una fila, `id = 1`), creada por el actualizador con `CREATE TABLE IF NOT EXISTS` y tomada con `INSERT … ON CONFLICT DO UPDATE … WHERE expires_at < unixepoch()`. Usa el reloj de D1 y vence a los 30 minutos. Dentro del mismo equipo, un segundo intento simultáneo responde `update_in_progress`.
- **Fallos:** si una migración falla no se publica el Worker nuevo y el reintento continúa desde la que falló. Si falla publicar, el reintento solo publica. Para volver atrás los datos, quien organiza usa D1 Time Travel (`wrangler d1 time-travel info <base>` y `wrangler d1 time-travel restore <base> --timestamp=<momento>`) y vuelve a publicar la versión anterior del Worker desde el panel de Cloudflare si hace falta.
- **Secretos:** publicar con Wrangler conserva los secretos del Worker. El actualizador nunca lee, pide ni regenera `PASSWORD_PEPPER` ni otro secreto, y la salida de Wrangler que se muestra pasa por un filtro que oculta valores largos.

**Ciclo de vida de los espacios en Cloudflare.** Cada espacio lleva una marca propia, y la creación se puede retomar, repetir y limpiar sin riesgo.

- **Marca:** la tabla `gtm_agent_space_meta` de su D1 guarda `marker` (`gtm-agent-space`), `space_id`, hash del correo de quien organiza, nombre, versiones, `state` y `step`. Los recursos se llaman `gtm-agent-<nombre>-<8 hex>`. Wrangler no admite etiquetas en D1 ni en la configuración del Worker, así que la marca es el nombre más esta tabla. `GET /gtm-agent-space` expone solo lo no secreto (`API.md` §10).
- **Compatibilidad con el nombre anterior del producto (relay).** Durante la ventana de una versión el escritorio acepta un Worker v5: ante un `401` repite la solicitud con `X-Relay-Proof` y `relay-request+jwt` (`space-client.cjs`), y reconoce la marca `relay-space`, la ruta `/relay-space`, la tabla `relay_space_meta`, el prefijo `relay-` de los recursos y la etiqueta `relay-owner-v1` (`LEGACY` en `space-meta.cjs`); también acepta enlaces `relay-app://` y lanzamientos del SDK marcados `relay-tracking-sdk`. Nunca cambian la etiqueta `relay-account-v1` con la que se deriva la clave maestra de cada contraseña ni el nombre del Worker y la base de un espacio ya creado, porque cambiarlos rompería el acceso (`SECURITY.md` §26).
- **Detectar antes de crear** (`space-discovery.cjs`): lista las bases D1 de la cuenta con el prefijo `gtm-agent-` (o `relay-`), lee la marca de cada una con la sesión de Wrangler y pregunta la versión por la ruta pública. Resultados: nada encontrado; espacio propio completo («Ya tienes un espacio en esta cuenta», con «Iniciar sesión» y, si está atrasado, «Actualizar»); espacio completo de otra persona (solo se cuenta, se explica la invitación y se deja crear el propio); creación interrumpida propia («Retomar» o «Eliminar y empezar de nuevo»). Crear otro a propósito exige `allowAnother`, y `space:create` lo vuelve a comprobar en el proceso principal.
- **Creación reanudable** (`space-provisioner.cjs`, ejecutada por `apps/desktop/scripts/provision-space.cjs`): base D1, migraciones, marca, Worker, secretos y alta. Cada paso es seguro de repetir, el último confirmado queda en `recovery.json` y en la marca, y un espacio retomado termina en la última versión de Worker y esquema que trae la app. Los nombres se comprueban contra bases y Workers existentes antes de usarse.
- **Eliminar una creación a medias** (`space-cleanup.cjs`): solo recursos con la marca y del correo de la persona, nunca con cuentas (`SECURITY.md` §28).
- **Manifiesto de versión** (`space-manifest.cjs`): `release.json` declara por versión los bindings (D1, KV, R2, colas, variables), los archivos estáticos y los nombres de secretos. La creación y el actualizador generan `wrangler.toml` desde ahí y crean solo lo que falta. Una versión que necesite un binding o un secreto nuevo lo declara en el manifiesto en el mismo cambio; una prueba lo exige comparándolo con `wrangler.toml` y `env.ts`.
- **Actualización con red de seguridad** (`space-update-safety.cjs`): antes de migrar se anota el marcador de D1 Time Travel en `recovery.json` (`lastBackup`). Si tras publicar el servicio nuevo no responde (`/v1/version` o `/gtm-agent-space`), el aviso ofrece «Volver a la versión anterior» (`wrangler rollback` a la versión anotada en `previousVersionId`). Restaurar la base queda como acción de la persona, con el comando visible.
- **SDK de tracking por espacio.** El Worker sirve el SDK como archivos estáticos (`[assets]` en el manifiesto, `public/sdk/v1/`, ver 7.7). La creación y la actualización lo incluyen en el proyecto que se despliega (`sdk-assets.cjs`), comprueban que el Worker publicado sirve el mismo `sdk-manifest.json` y anotan la versión en `gtm_agent_sdk_install` (informada en `GET /v1/version`). Una actualización nunca baja el SDK de un espacio. Una propiedad se asocia al espacio que sirve su SDK con una atestación firmada por Electron (`gtm_properties.sdk_origin`, `SECURITY.md` §29).
- **«Actualizar SDK» (opcional).** `apps/desktop/src/sdk-update.cjs` consulta los lanzamientos firmados de GitHub Releases (`sdk-vX.Y.Z`, `GTM_AGENT_SDK_RELEASES_URL`), verifica la firma Ed25519 del manifiesto con las llaves públicas fijadas en la app y cada archivo por SHA-256 y, solo si quien organiza lo confirma después de ver las notas, lo despliega con el mismo actualizador (respaldo, bloqueo, comprobación de lo servido y «Volver a la versión anterior»). Exige el Worker y el esquema al día y una versión mayor que la instalada. La interfaz está en el panel «Versión del SDK» del espacio activo (`components/sdk-version-panel.tsx`).

### 2.3 Reglas de escritorio

Las reglas de seguridad (Stape, cuentas, aprobaciones, ChatGPT, actualización de espacios y SDK) están en `SECURITY.md` §25 a §29.

| Tema | Regla |
|---|---|
| Producto | Proyecto abierto y gratuito, licencia MIT, sin garantía de costo cero (IA, correo, cuotas y distribución). |
| Espacios | Cada espacio tiene su Worker y D1 en la cuenta de Cloudflare de quien lo crea (el Propietario). Cada integrante tiene su SQLite local. Una persona puede estar en varios espacios. Solo el Propietario necesita Cloudflare. Sin Firebase, Firestore ni Google Cloud. |
| Cloudflare | Sin cliente OAuth propio: se usa el inicio de sesión de Wrangler y se muestra qué cuenta se usará antes de crear recursos. |
| Identidad | Cuentas propias con correo y contraseña, iguales para todos y desde cualquier equipo, sin servicios de identidad externos. Solo Gmail o correos de empresa. Ver 13. |
| Sesión | «Mantener la sesión iniciada», marcada por defecto. Se guarda como `remember` en `current.json` del almacén de identidad (`apps/desktop/src/identity-store.cjs`); desmarcada, la sesión no se recupera al volver a abrir la app. |
| Quién publica | El Propietario y quien reciba de él «Puede publicar». GTM además exige que la cuenta de Google de la persona tenga permiso de publicación. La IA nunca publica. |
| GTM y GA4 | Servidores MCP de Stape con la cuenta de Google de cada persona (la de su correo en producción) y botón «Sincronizar». |
| QA | Environment `latest` en lectura, con la versión creada justo antes de probar (7.2). |
| Monitoreo GA4 | Parte integrada del producto, nunca un servicio aparte. Recolecta mientras la app está abierta, recupera huecos al abrir (hasta `MAX_GAP_BACKFILL_DAYS = 30`) y no marca una propiedad como desconectada por tener la app cerrada. |
| Modelo de IA | Clave de cada persona o su suscripción de ChatGPT. La credencial es personal, se guarda cifrada en su equipo y no se comparte. |
| Sincronización | Solo manual: «Actualizar del equipo» y «Compartir cambios». Compartir no publica en GTM. Los chats son privados salvo que se compartan. |
| Correo | Avisos dentro de la app siempre. El correo es opcional y usa la clave del Propietario como secreto del Worker. |
| Otros | Modo demo aislado. Los usuarios no necesitan Git. |

**Componentes.** Proceso principal de Electron: sesión, almacenamiento protegido por Windows y autorización con Stape en el navegador del sistema. Backend local: chat y modelo de IA, herramientas `gtm_`, módulo único de acceso a Stape, cola local, navegador de QA y SQLite. Interfaz: pantallas, sin credenciales. Worker y D1 del espacio: membresía, invitaciones, datos compartidos, registros de aprobación y auditoría. Datos locales: borradores, chats, claves de IA y acceso a Stape. Datos del espacio: pendientes, aprobaciones, historial, catálogo, alertas, reglas y resultados compartidos.

**Stape: servidores y experiencia.** Servidores `https://gtm-mcp.stape.io/mcp` y `https://mcp-google-analytics.stape.io/mcp` (dirección configurable). GTM Tracking Agent es cliente MCP con registro dinámico y PKCE. Antes de conectar se informa que los datos pasan por Stape y que Stape guarda el acceso a Google; sus [términos](https://stape.io/terms-conditions) no mencionan este uso y permiten cambios. El permiso se pide al usar GTM o GA4 por primera vez y puede posponerse. «Sincronizar» vuelve a leer cuentas, contenedores y propiedades y muestra la fecha de la última sincronización (no hay sincronización automática). La ayuda «¿No encuentras tu cuenta?» explica cómo dar acceso a ese correo en GTM y GA4. Lista única con buscador; si la autorización vence, «Reconectar»; desconectar impide nuevas consultas.

**Stape: cobertura de GTM.** Cada operación del backend tiene una acción equivalente en Stape (environments, `quickPreview`, crear versión, publicar e importar plantillas de la galería). Adaptaciones: resultados paginados por número de página y el contenido de una versión por tipo de recurso en bloques de 20 (la guarda del SDK, la comprobación de QA y el Catálogo leen todo o fallan); listas de tags y triggers con `fresh` para evitar caché; `fingerprint` al publicar y actualizar; errores como respuestas MCP; comprobar `compilerError`, `mergeConflict`, el `authorizationCode` del environment y la referencia de galería; la guarda del SDK compara campo por campo con las respuestas de Stape. Las versiones se guardan por huella y las comparaciones simultáneas se comparten (`stape/version-cache.ts`, `approval/workspace-snapshot.ts`).

**Stape: concurrencia.** `stape/gateway.ts` aplica la lista permitida de `policy.ts` y luego pone la llamada en una cola con concurrencia acotada (`stape/scheduler.ts`, 4 a la vez por defecto, `GTM_AGENT_STAPE_CONCURRENCY` de 1 a 8). Ante un error de cuota la concurrencia baja a 1 de inmediato y sube de a uno cada 30 s sin nuevos errores. Las lecturas idénticas simultáneas comparten una sola llamada (el resultado no se guarda). La lectura de una versión completa pide a la vez todas las páginas de todos los tipos usando los totales del resumen, y falla si lo recibido no cuadra con el resumen. Las listas del workspace (tags, triggers y variables) se piden juntas y sus páginas en serie, porque Stape solo informa `hasNextPage`. La comprobación de que un workspace pertenece a la propiedad se guarda un minuto (solo los aciertos). Cada llamada abre su propia conexión MCP.

**Stape: cuota.** Un error de cuota de Google (429) se espera y se reintenta (`stape/retry.ts`): hasta 5 intentos, espera exponencial de 2 s a 30 s con jitter (entre 50 % y 100 %), `Retry-After` si Stape lo informa (nunca menos de lo pedido, hasta 5 min) y un máximo de 60 s esperando en total. Solo se reintenta lo que se puede repetir sin riesgo: lecturas (`get`, `list`, `live`, `latest`, `getStatus`, `lookup`, `snippet` y las de Analytics) y las escrituras idempotentes `update` (lleva la huella, así que una repetición de algo ya aplicado falla por conflicto en vez de duplicar), `moveEntitiesToFolder`, `sync` y `quickPreview`. Nunca se reintentan `create`, `remove`, `createVersion`, `publish`, `importFromGallery`, `resolveConflict` ni acciones desconocidas. Si se rinde, el error conserva `GTM_QUOTA_EXCEEDED` (`retryable`) con un mensaje en español que pide esperar un minuto (o, para una escritura no repetible, explica que no se repite sola para no duplicarla).

**Stape: cobertura de GA4.** Servidor de solo lectura: lista de propiedades, detalles e informes con cuota. No ofrece flujos de datos (el ID de medición se toma de la configuración de Google en GTM o se pide, y se avisa si no se puede comprobar) ni filas vacías: los días sin eventos no vienen, las filas no llegan ordenadas y una propiedad sin datos devuelve cero filas, así que el recolector ordena y completa con ceros. Los límites de uso de Stape no están publicados.

## 5. Modelo de trabajo: workspace acumulado (por defecto) o aislado (bajo petición)

### 5.1 Por qué no un workspace efímero por tag

`create_version()` empaqueta todas las entidades presentes en el workspace, no solo la última pedida. Un workspace efímero por tag fragmentaría las publicaciones e impediría agrupar cambios relacionados.

### 5.2 Modelo por defecto: workspace acumulado y persistente

Hay un único workspace activo por propiedad. Cada tag nuevo se agrega a ese workspace y se registra como item pendiente en `pending_items` (esquema en `DATABASE.md`; `qa_status`: `pending`, `approved`, `in_review`, `paused`, `manual_required`; `rejected_at`/`rejected_note` marcan un rechazo, independiente de `qa_status`).

`create_version` borra el workspace de origen y GTM deja una default nueva. Por eso `gtm_create_version` (`mcp/tools/gtm-versions.tools.ts`) resuelve la default vigente después de versionar, la guarda como workspace activo de la propiedad y reapunta los items del workspace versionado (`reassignPendingItemsWorkspace`). Dos `create_version` simultáneos sobre el mismo workspace devuelven `Workspace is already submitted`: el cliente reintenta hasta 3 veces con espera creciente y, si el envío es humano, el error se propaga.

### 5.3 Workspace aislado bajo petición explícita

Cuando se pide explícitamente poner un cambio en otro workspace (por ejemplo, para aprobarlo y publicarlo sin esperar al resto):

```typescript
gtm_create_isolated_workspace(name: string, reason: string): Promise<{ workspaceId: string }>
```

Sigue el mismo ciclo completo (crear, QA, versión, aprobación y publicación) de forma independiente del workspace acumulado.

## 7. QA automatizado: Preview mediante `Environments`

### 7.1 Por qué no se automatiza la UI de Tag Assistant

El Preview interactivo de GTM (`gtm_preview=QUICK_PREVIEW`) solo funciona en el navegador donde se inició sesión en la cuenta de Google. Automatizarlo exigiría mantener una sesión de Google persistente y depender de comportamiento de UI no documentado.

### 7.2 Recurso `Environments`

Un environment expone `environmentId`, `type`, `name`, `enableDebug`, `authorizationCode` y, solo en los de tipo `user`, `containerVersionId`.

- `authorizationCode` se usa como `gtm_auth`.
- `environmentId` construye `gtm_preview=env-{environmentId}`.

**Regla: se reusa el environment estándar `latest` en solo lectura, nunca se crea ni se reautoriza uno propio.** Crear o reautorizar un environment exige permiso Publish en GTM, y el camino del agente no publica. `gtm_bind_qa_environment` (`gtm/environments.ts`) llama `listEnvironments` y devuelve el environment de tipo `latest`: existe en todo contenedor, trae `authorizationCode` y sirve la última versión **creada** (no la publicada). Por eso el ciclo de QA crea una versión desde el workspace del item (`gtm_create_version`) inmediatamente antes de abrir el navegador.

- Un environment de tipo `workspace` no se elige por nombre: el nombre es solo una etiqueta y puede no coincidir con lo que sirve.
- **La versión servida tiene que contener la entidad del item.** `assertEntityPresentInVersion` (`qa/run-qa-cycle.ts`) lo comprueba antes de abrir el navegador (también en el QA cruzado, para ambos lados) y falla con el motivo real. Sin esa comprobación, un QA contra una versión sin el cambio daría `dataLayer` vacío y parecería un problema del tag.

El `containerVersionId` se pasa siempre como registro auditable de qué se probó. El `environmentId` se guarda en `gtm_properties.qa_environment_id` solo como auditoría; la resolución siempre es en vivo.

### 7.3 Interceptar la petición de red en vez de confiar en la URL de página

Algunos sitios (SPAs con router propio, CDNs que cachean el snippet, Shopify Custom Pixel) no propagan `gtm_auth`/`gtm_preview` desde la URL de la página. Por eso se intercepta la petición al script de GTM:

```javascript
await page.route('**://www.googletagmanager.com/gtm.js*', async (route) => {
  const url = new URL(route.request().url());
  url.searchParams.set('gtm_auth', authorizationCode);
  url.searchParams.set('gtm_preview', `env-${environmentId}`);
  url.searchParams.set('gtm_cookies_win', 'x');
  await route.continue({ url: url.toString() });
});
```

**Captura de red.** La sesión arma `networkCalls` con el listener de la página y con CDP (`Network.requestWillBeSent`), porque las etiquetas de plataforma mandan su hit con `navigator.sendBeacon` y Playwright no emite `page.on('request')` para beacons. GA4 manda POST con los parámetros en el cuerpo (el evento viaja como `en=` agrupado con otros hits). El cuerpo se pide aparte (`Network.getRequestPostData`) y se guarda en `NetworkCall.body`. `waitForNetworkMatch` compara los fragmentos contra URL y cuerpo, con ventana propia (`QA_NETWORK_MATCH_TIMEOUT_MS`, 10 s). Para validar un tag de evento de plataforma se usa un fragmento del propio evento (por ejemplo `en=<evento>`), porque un fragmento genérico de dominio lo satisfaría la etiqueta base. Con `networkMatchAll` se exige cada fragmento (contra URL y cuerpo, tolerando `%20`/`+`), así el QA comprueba tag, evento y parámetros en una sola corrida.

### 7.4 Timing en SPAs: esperar el evento, no un tiempo fijo

El SDK nunca empuja el nombre del evento como `event`. `dispatch()` (`sdk/tracking-sdk.js`) despacha todo evento como tipo genérico más nombre: `track()` produce `{event: 'custom.track', event_name, event_data}` y `ecommerce()` produce `{event: 'ecommerce.track', event_name, event_data, ecommerce}`, con `event_name = toSnakeCase(config.name)`. Comparar solo contra `entry.event` daría falsos positivos con cualquier otro `custom.track` del sitio. El criterio correcto es el par tipo y nombre, el mismo que usa la validación del propio SDK y que el backend espeja en `buildDataLayerMatcher` (`browser/datalayer.ts`):

```javascript
const expected = { event: 'custom.track', eventName: toSnakeCase(config.name) };
await page.waitForFunction(
  (m) => (window.dataLayer || []).some((entry) => entry.event === m.event && entry.event_name === m.eventName),
  expected,
  { timeout: 5000, polling: 100 }
);
// evento que el contenedor del cliente ya empujaba: string crudo contra entry.event
await waitForDataLayerEvent(page, 'generate_lead');
```

`toSnakeCase` está duplicado a propósito en el backend con el mismo algoritmo que el SDK (acentos a ASCII, separadores ` -_` colapsados, sin guion bajo final). El backend compara el par tipo y nombre solo cuando el `qaSpec` trae el `eventConfig`. `expectedEvent` como string queda para un push que ya existía en el contenedor.

### 7.5 Contenedores server-side (sGTM)

Fuera de alcance. Exigirían el header `X-Gtm-Server-Preview` en las peticiones al servidor de tagging.

### 7.6 Encontrar un elemento por descripción, sin CSS/ID (`browser_find_element`)

El producto es para personas no técnicas, así que no se les pide un selector. `browser_find_element(baseUrl, description)` (`browser/discovery.ts`, `findElement`) lo resuelve sin dependencias nuevas:

1. **Candidatos por rol ARIA:** `page.getByRole('button').all()` y `page.getByRole('link').all()`, que resuelven accesibilidad real (`<input type="submit">`, `[role="button"]`, íconos con solo `aria-label`).
2. **Matching por descripción** (`browser/element-finder.ts`, `matchElementsByDescription`, función pura): tokeniza la descripción y el texto visible de cada candidato, tolera errores de tipeo y tildes (`levenshteinDistance` de `lib/similarity.ts`) y suma un bonus si la descripción menciona una ubicación ("arriba", "en el header", "abajo") que coincide con la posición del candidato. Un único candidato con match total es `exactMatch`; empates o matches parciales quedan en `similarMatches`, y nunca se elige solo ante ambigüedad.
3. **Jerarquía de identificadores** (`analyzeElement` en `runner.ts`, dentro del navegador): id (corta la recursión), primer atributo `data-*`, `aria-label`, tag más primera clase propia y, como último recurso, tag más `nth-of-type`. La garantía de unicidad es el path completo encadenado con `>`. El selector es siempre CSS normal, nunca un ref efímero de Playwright, porque se guarda en `pending_items.qaSpec.interactions` y se reusa en otra sesión de navegador.
4. **`mode: 'pattern'`** (componente repetido, como "todos los productos"): `analyzeElement` calcula `componentSignature` (primera clase del ancestro clasificado más cercano, tope 6 niveles) y `relativeSelector`. `findPatternMatches` agrupa por firma, descarta grupos de una sola instancia y matchea la descripción contra el nombre del componente. El selector devuelto (`.{componentSignature} {relativeSelector}`) cubre todas las instancias actuales y futuras. `wordsMatch` tolera singular y plural en español por prefijo.
5. **Ante ambigüedad, nunca visión por defecto:** el `sessionId` devuelto permite `browser_screenshot(sessionId)` para que la persona confirme. Las referencias espaciales relativas ("después de Nosotros", "el segundo") las resuelve el modelo con los candidatos devueltos y, si hace falta, la captura.

No se usa una librería de terceros (Stagehand, browser-use) porque exigiría una llamada de IA aparte por búsqueda y no cubre todos los proveedores del producto.

### 7.7 SDK de tracking compartido (`window.tracker`): motor único, instalado una vez por propiedad

Un motor compartido (`sdk/tracking-sdk.js`, detalle en `sdk/README.md`) resuelve la delegación de eventos, la extracción de parámetros y el despacho al dataLayer. Cada tag de evento es solo datos (`EventConfig`) envueltos en `window.tracker.registerEvent(config)`.

Dos piezas en el mismo archivo:

1. **Despacho:** normalización recursiva de cada valor (keys a snake_case, descarta vacíos, nulls y ceros, corta referencias circulares y profundidad excesiva, parsea números en texto), deduplicación de 2 segundos por evento, límite de 50 KB por payload y patrón de reset (`{event_data: null}` o `{event_data: null, ecommerce: null}` antes del push real). Expone `track(name, eventData)` y `ecommerce(name, eventData, ecommerceData)`. `user_id` (también `userId`/`userid`) es el único parámetro con tratamiento propio: un valor de texto o numérico no vacío se hashea a SHA-256 (hex) antes del push y cualquier otro tipo se descarta. El identificador nunca viaja crudo al dataLayer.
2. **Engine:** delegación de eventos DOM, intercepción de red, multi-trigger, `MutationObserver`, extracción de parámetros, filtros, deduplicación de clicks y storage. Es autocontenido y termina resolviendo `window.tracker` a sí mismo.

**Servido por cada espacio.** No hay un SDK central ni un Worker de GTM Tracking Agent que lo publique: el tráfico de los visitantes de un sitio queda en la cuenta del cliente. El Worker del espacio (`apps/cloudflare`) sirve `/sdk/v1/tracking-sdk.js`, `/sdk/v1/tracker-qa.js` y `/sdk/v1/sdk-manifest.json` como archivos estáticos (`[assets] directory = "./public"`, `run_worker_first = false`). `public/_headers` fija `Content-Type: application/javascript`, `Access-Control-Allow-Origin: *`, `X-Content-Type-Options: nosniff` y `Cache-Control: public, max-age=3600, must-revalidate` (nunca `immutable`, porque la ruta es estable; el módulo de QA lleva 300 s). Cada archivo empieza con `/*! gtm-agent-tracking-sdk <versión> <archivo> */`. `sdk/build.cjs` (`npm run sdk:build`) minifica con esbuild y produce un paquete determinista más `sdk-manifest.json` (`{ schema, version, files: [{ name, sha256, bytes }], minAppVersion, notes }`); la versión sale de las fuentes (`__trackingSdkVersion` y `QA_VERSION`, que deben coincidir). La creación y la actualización de un espacio copian ese paquete a `public/sdk/v1/`, comprueban que el Worker publicado sirve el mismo manifiesto y solo entonces anotan la versión en `gtm_agent_sdk_install` (ver 2.2). La URL del tag sale siempre de `gtm_properties.sdk_origin` (`gtm/sdk-origin.ts`), que solo acepta `https://<nombre>.workers.dev` y solo se escribe con una atestación firmada por Electron (`SECURITY.md` §29).

**Origen de los overlays de QA.** Sin origen inyectado (el build normal, el que sirven los espacios), `tracker-qa.js` toma el origen de su propia URL (`document.currentScript`, o `__trackingSdkQaModuleUrl` que deja el core al inyectarlo): es el Worker del espacio. Ahí verifica el enlace (`POST <origen>/qa/verify`) y manda la selección (`POST <origen>/qa/picks/:id`), con el sobre `{ p, s, k }` que firma el backend local con la clave Ed25519 del equipo (7.9, 7.10 y `SECURITY.md` §30). Solo acepta `https` (o `http` en `localhost`). El origen nunca sale del enlace. Si el SDK se construye con `GTM_AGENT_SDK_API_ORIGIN` (web), usa `POST <origen>/api/qa-links/verify` y `<origen>/api/element-picks/:id` del backend web, con la firma HMAC. El QA de la app (Playwright) y Preview 1 no dependen de nada de esto.

**CSP de los sitios.** Si el sitio restringe `script-src` (o `connect-src`), debe permitir el origen del Worker de su espacio; la pantalla de instalación del SDK lo muestra.

**Instalación: un único tag por propiedad, en su propio workspace aislado.** `ensureTrackingSdkInstalled` (`gtm/tracking-sdk-install.ts`) crea, si no existe, un tag `html` (`buildTrackingSdkTagHtml`) disparado por el trigger «Initialization - All Pages» (`type: 'INIT'`). Si el contenedor no tiene un trigger de tipo `INIT`, lo crea y lo registra como entidad gestionada. El tag se detecta por nombre exacto (`TRACKING_SDK_TAG_NAME`, `SDK de Tracking`), solo para el caso de un tag creado en una corrida anterior y aún sin publicar. Si está instalado se resuelve con `gtm_properties.tracking_sdk_tag_id` (guardado la primera vez que se publica) contra la versión publicada real, nunca inspeccionando un workspace: un rename en GTM no lo rompe y un borrado a mano hace que se recree. Nunca se reusa un tag Custom HTML cualquiera del workspace, porque un workspace nuevo es una copia de todo lo publicado.

Se llama desde tres lugares que comparten la misma función:

- **Al conectar una propiedad** (`POST /api/gtm-onboarding/setup`, `gtm/onboarding-routes.ts`). Nunca bloquea la conexión: cualquier error se registra y se ignora.
- **Publicación automática, el único flujo del sistema que publica sin Pendientes, QA ni Aprobación** (`CLAUDE.md` y `.claude/rules/security.md`). `installAndPublishTrackingSdk` (`gtm/sdk-install-and-publish.ts`) resuelve con `getOrCreateSdkWorkspace` un workspace aislado y exclusivo del SDK (nombre fijo `Instalación del SDK`; también se reconoce el nombre anterior con prefijo `[Agent] `), instala, crea una versión, registra una aprobación real (`createApprovalRecord`, `approvedBy` de la sesión que disparó la acción) y publica con `gtm_publish_version` y su verificación server-side de siempre. El guard `isWorkspaceCleanExceptSdkInstall` (usa `computeWorkspaceDiff` de `approval/diff.ts`) corre siempre: si encuentra otro cambio, el tag queda instalado sin publicar y lo resuelve el panel de Aprobación. "Instalado y publicado" se decide siempre contra la versión publicada, no contra la existencia del tag en un workspace. Es seguro solo porque el contenido es fijo y nuestro y nada más toca ese workspace.
- **Desde el chat**, con la tool `gtm_ensure_tracking_sdk_installed` (`API.md` sección 6), que el prompt manda llamar antes del primer tag de tracking de cada propiedad. Usa el workspace compartido, no el aislado, para que se revise junto al tag de evento por Pendientes, QA y Aprobación.

**Excluido del Catálogo**, y por lo tanto de Monitoreo GA4 y del vocabulario que ve el chat: `reconcileAfterPublish`/`resolveAgentManagedEventsInVersion` (`catalog/reconcile.ts`) lo excluyen por nombre (`TRACKING_SDK_TAG_NAME`). Sí queda registrado como entidad gestionada.

**Botón «Verificar» y estado en el detalle de la propiedad.** `POST /api/properties/:propertyAlias/sdk-install` (`gtm/routes.ts`, `API.md` sección 4; `SECURITY.md` §26 fija el rol) llama a `installAndPublishTrackingSdk` y deja propagar cualquier error de GTM. La interfaz (`connection-panel.tsx`, `useInstallTrackingSdk` en `hooks/use-property-lifecycle.ts`) muestra «SDK fue instalado» para `already-installed` e `installed-and-published`, y mensajes propios para `sdk-not-configured` e `installed-not-published`. `GET` en la misma ruta (`viewer`+, `getTrackingSdkStatus`) es de solo lectura, nunca crea ni consulta workspaces, y alimenta el indicador «Instalado»/«No instalado» (`useTrackingSdkStatus`), que se invalida al terminar el botón.

**Qué genera el chat por evento.** Un objeto `EventConfig` (schema en `sdk/README.md`) envuelto así:

```html
<script>
(function() {
  'use strict';
  window.tracker.registerEvent({ /* EventConfig */ });
})();
</script>
```

El envoltorio `<script>` es obligatorio: GTM inyecta el `html` de un tag como markup y un JavaScript sin envoltorio queda como texto inerte. `ensureScriptWrappedHtml`/`normalizeTagHtmlParameters` (`gtm/mappers.ts`) lo aplican en `tagConfigToPayload` y `mergeTagPatch` a todo tag con `html` no vacío. Es una normalización de formato, nunca de contenido.

**Buzón de arranque.** El `<script src>` del SDK es asíncrono y su orden contra los triggers de GTM no es determinista. El tag del SDK lleva en la línea 1 un comentario con la marca `SDK de Tracking` (`TRACKING_SDK_INSTALL_MARKER`, `gtm/mappers.ts`) y, en la línea 2, un único `<script>` que define el buzón (`window.trackerQueue` y un `window.tracker` cuyos `registerEvent`/`track`/`ecommerce` solo encolan), inyecta el SDK real con `async` y avisa por consola a los 5 segundos si el SDK no llegó y la cola tiene items. Como el tag del SDK va en Init y los tags de evento después, el buzón ya existe cuando corre un tag de evento; el SDK vacía la cola al arrancar (`processTrackerQueue`). La marca es lo que distingue el tag del SDK: `isEventTagHtml` es "contiene `window.tracker` y no lleva la marca". En el QA, como el registro se pierde en cada recarga, `runQaSuite`/`runPairedQaSuite` esperan el registro del item (`_events[eventConfig.id]`, `waitForTrackerRegistration`) antes de la primera interacción que no sea `goto`.

**Trigger de un tag de evento.** Por defecto **Page View** (`Page View - All Pages`, `type: 'PAGEVIEW'`): `gtm.js` ejecuta los tags de Init antes que los de Page View. DOM Ready, Window Loaded y los triggers de interacción (Click, Custom Event, Form Submit) se respetan. El backend solo reemplaza **Init** (`BEFORE_SDK_TRIGGER_TYPES = ['INIT']`), que puede disparar antes que el tag del SDK, y cualquier id irresoluble en el workspace. `resolveEventTagFiringTrigger` (`gtm/event-tag-trigger.ts`) detecta el tag de evento por su `html` y lo pasa al Page View sin filtros existente o a uno nuevo `Page View - All Pages` (movido a la carpeta del agente y registrado como entidad gestionada), con un `log.warn`.

**Arranque e instalación del SDK.** El engine arranca apenas se ejecuta el script; solo el `MutationObserver` y los overlays de QA esperan a `document.body`. Cargarlo dos veces (GTM y `<head>`) es un no-op con guard de idempotencia (`__trackingSdkDispatcher`/`__trackingSdkEngine` y `__trackingSdkVersion`). Por consola deja `[tracking-sdk] activado vX.Y.Z (readyState=…, body=…)` o `[tracking-sdk] carga duplicada ignorada (ya activo: vX.Y.Z)`. El guard solo protege entre cargas v1.2.0 o posteriores, por eso importa el `max-age`. Para llamadas a `window.tracker.*` escritas a mano en el sitio, el SDK admite el snippet de cola del `<head>` (`processTrackerQueue`). El objeto de despacho y el `window.tracker` provisorio delegan en el engine una vez que arrancó, así que una referencia guardada (`var t = window.tracker`) sigue funcionando. `history.replaceState` cuenta como navegación SPA y notifica a todos los eventos con `spa: true`. Con el storage bloqueado o la cuota llena el evento igual llega al dataLayer y la dedup persistente cae a memoria. `element-visible` observa también los elementos que aparecen después del registro. Los overlays de QA manual y de selección asistida viven en `sdk/tracker-qa.js`, que el core inyecta solo si la URL trae `?tracker_qa=` o `?tracker_pick=`, desde la misma carpeta que el core. Detalle en `sdk/README.md`.

**Compatibilidad de código.** El código que vive dentro de GTM (el tag de instalación y el script de `registerEvent` por evento) es ES5 estricto. El SDK se mantiene también en ES5 por consistencia.

### 7.8 Preview 1: validar el `EventConfig` sin tocar GTM

El QA real (`browser_run_qa_suite`, 7.2 a 7.4, "Preview 2") crea una versión y liga un environment en cada corrida. **Preview 1** (`browser_preview_event_config`, `API.md` sección 6, `runEventConfigPreview` en `browser/event-config-preview.ts`) valida el mismo `EventConfig` contra la página real sin tocar GTM: nunca crea versión, nunca liga un environment, nunca inyecta `gtm_auth`/`gtm_preview`.

Abre la página (`page.goto(baseUrl)`), inyecta el SDK que trae la app (`page.addScriptTag({ content })`, `browser/bundled-sdk.ts`, sin red ni dependencia del Worker de ningún espacio), espera `window.tracker` y llama `window.tracker.registerEvent(eventConfig)`. Desde ahí reusa las mismas funciones que Preview 2 (`performInteraction`, `waitForDataLayerEvent`, `readDataLayer`, `browser/qa-interactions.ts`/`datalayer.ts`).

- **Un `goto` entre interacciones reinstala y vuelve a registrar el `EventConfig`**, porque recargar la página borra el registro anterior.
- **En el chat:** el `CHAT_SYSTEM_PROMPT` (`ai/chat-prompt.ts`) manda llamar a `browser_preview_event_config` antes de `gtm_create_tag`/`gtm_register_pending_item`. Con `passed: false` el chat corrige el `EventConfig` y reintenta; nunca crea un tag con un `EventConfig` que no pasó. El `EventConfig` se guarda en `qaSpec.eventConfig` (`QASpec.eventConfig`, `gtm/types.ts`) al registrar el pending item.
- **No es la revisión humana.** Un item en `manual_required` no se resuelve con otra corrida de Preview 1 en el mismo navegador automatizado, sino con el QA manual de 7.9, que corre en el navegador de la persona.
- `launchBrowser()`/`newContext()`/`newPage()` están dentro del `try/catch`: un fallo de arranque de Playwright devuelve `passed: false` con un mensaje claro. La protección SSRF (`lib/ssrf-guard.ts`, `assertPublicHttpUrl`) corre siempre antes: solo `http`/`https` y rechaza hosts que resuelven a rangos privados o reservados (RFC1918, loopback, link-local, incluido `169.254.169.254`). Límite conocido: no mitiga DNS rebinding.

### 7.9 Bloqueo externo (CAPTCHA o detección de bot): detectar y avisar

- **Detección** (heurística sobre el texto de `result.error`, sin garantía): categoría `external_block` de `FailureCategory`, primer chequeo de `classifyFailure` (`qa/failure-classifier.ts`), con patrones como `/captcha|are you (a )?human|unusual traffic|access denied|forbidden|cloudflare|net::err_|page\.goto:.*timeout/i`. Acción sin reintentos, porque reintentar contra el mismo bloqueo no aporta.
- **Estado `manual_required`** (`pending_items.qa_status`): `persistAndClassify` (`qa/run-qa-cycle.ts`) lo asigna ante `external_block`. `in_review` significa "hay un error de configuración"; `manual_required` significa "un bloqueo externo impidió decidir y hace falta una persona". «Ejecutar» del panel de Pendientes (`POST .../run-qa`, `qa/routes.ts`) incluye `manual_required` para volver a encolarlo.
- **Secuencia:** Playwright corre siempre primero. Solo si termina en `manual_required` aparece en Pendientes (`entity-evidence-dialog.tsx`, `qa-evidence-dialog.tsx`, `entity-debugview-dialog.tsx`) el motivo y el botón «Abrir QA manual».
- **QA manual: el navegador de la persona corre la validación.** `apps/frontend/lib/manual-qa-link.ts` (`requestManualQaLink`) pide el enlace a `POST /api/qa-links` (`browser/qa-link-routes.ts`), que arma la URL del sitio (`qaSpec.baseUrl`) con un parámetro `tracker_qa` que lleva en base64url el `expectedEvent`/`eventConfig` del item y la firma del payload (`browser/qa-links.ts`). En escritorio firma con la clave Ed25519 de este equipo (`browser/qa-signing-key.ts`, sobre `{ p, s, k }`) y exige que la propiedad tenga espacio (`gtm_properties.sdk_origin`); en la web, HMAC con `QA_LINK_SECRET`. Sin firma, cualquiera podría inyectar eventos arbitrarios en el dataLayer de un cliente. El enlace se pide al abrir el diálogo (vence a los 10 minutos) y el botón hace `window.open(link, '_blank')` de forma síncrona dentro del clic. `sdk/tracker-qa.js` (`initManualQaOverlay`/`renderQaPanel`) valida primero la firma: en escritorio contra el Worker del espacio (`POST /qa/verify`, con la clave pública registrada), en la web contra `POST /api/qa-links/verify`. La clave privada o el secreto nunca salen del backend, porque el SDK es JavaScript público. Un payload sin firma, manipulado o vencido se ignora. Con la firma válida, registra el `eventConfig`, muestra un panel propio (Shadow DOM) que observa `window.dataLayer` y marca cuándo aparece el evento. `POST /api/properties/:propertyAlias/pending-items/:id/manual-preview-opened` (`qa/routes.ts`, `viewer`+) solo registra quién y cuándo abrió el enlace (`manualPreviewResult` queda `null`); el veredicto lo da la persona.
- **Aprobación manual** (`POST /api/properties/:propertyAlias/pending-items/:id/approve-manually`, `qa/routes.ts`, `approveManually` en `gtm/pending-items.ts`, `approver`+): es el único camino para que el juicio humano lleve un item bloqueado a `qaStatus: 'approved'`, que es lo único que `syncPauseState` deja publicar. Exige una nota y solo se admite si el item está exactamente en `manual_required`. Deja `manualApprovalNote`, `manualApprovedBy` y `manualApprovedAt` (expuestos en `GET .../qa-result`).

### 7.10 Selección visual asistida: cuando el bloqueo pasa antes de que exista un tag

`browser_find_element` (7.6) y Preview 1 (7.8) usan el mismo Playwright del backend. Si el sitio bloquea la automatización ahí, todavía no hay `pending_item` al que atar un QA manual, y no se le pide a la persona un selector ni nada técnico.

- **Detección** (`browser/external-block.ts`, `looksLikeExternalBlock`, compartida con `failure-classifier.ts`): `findElement` devuelve `blocked: { reason }` en vez de lanzar o devolver candidatos de la página de bloqueo. Con `blocked`, `exactMatch`/`similarMatches`/`patternMatches` quedan vacíos. La sesión sigue registrada para `browser_screenshot(sessionId)`.
- **El chat lo recuerda:** tras un `blocked`, el `CHAT_SYSTEM_PROMPT` indica no reintentar la automatización contra ese `baseUrl` en la conversación.
- **`browser_request_manual_pick`** (`mcp/tools/browser.tools.ts`), solo para el caso bloqueado: crea una fila en `element_picks` (`DATABASE.md`) y devuelve un enlace de un solo uso que se muestra como botón «Abrir selector en el sitio». `createElementPick` (`browser/element-picks.ts`) firma (`encodeSignedEnvelope`, `browser/qa-links.ts`) y codifica `{ id, triggerType, purpose, draftEventConfig }` en el parámetro `tracker_pick`. `triggerType` y `purpose` los decide el chat. `purpose: 'discover'` busca la sección o el elemento antes de crear el tag; `purpose: 'validate'` prueba un `eventConfig` ya armado y reemplaza a Preview 1. Lleva `propertyAlias`, así que pasa por el filtro de RBAC de `restrictToolsToAccessibleProperties` (`ai/chat-tool-access.ts`, `viewer`+), y `requestedBy` se sobrescribe ahí con el usuario real.
- **Consumo atómico y vencimiento:** `consumeElementPick` verifica `status = 'pending' AND expires_at > now()` dentro del `UPDATE`, igual que `verifyAndConsumeApprovalRecord`. Vence a los 10 minutos y es de un solo uso.
- **`GET /api/element-picks/:id`** (con sesión, `viewer`+): la interfaz del chat lo consulta cada 1 a 2 segundos mientras siga `pending`, para retomar la conversación sola. En escritorio, después de autorizar y mientras siga pendiente y sin vencer, `syncElementPickFromSpace` (`browser/element-picks.ts`) pregunta al Worker del espacio de la propiedad (`GET <sdk_origin>/qa/picks/:id`, firmado con la clave del equipo, `browser/qa-space.ts`: solo `https`, 8 s como máximo, sin redirecciones y con respuesta acotada) y, si la selección llegó, la consume con `consumeElementPick`. Un fallo del espacio deja la selección pendiente.
- **Envío desde el panel.** En escritorio el panel manda la selección al Worker del espacio (`POST /qa/picks/:id`, pública, con el sobre firmado), que guarda solo el primer envío hasta que el backend la lee. `createElementPick` no necesita `APP_PUBLIC_URL`, pero sí que la propiedad tenga espacio. En la web, **`POST /api/element-picks/:id`, la ruta sin sesión:** la llama el panel a través de una ruta pública de la interfaz (`apps/frontend/app/api/element-picks/[id]/route.ts`, CORS abierto, reenvía la IP del visitante en `x-forwarded-for` para el rate limit). El token es la única autorización. `server.ts` exceptúa del gate de sesión solo `POST` sobre ese path; `GET` sigue exigiendo sesión.
- **Confirmación de dominio:** `buildSystemPrompt` (`ai/chat-system-prompt.ts`) agrega, solo en el primer turno y si la propiedad activa tiene `baseUrl`, una instrucción para confirmar con la persona el dominio de trabajo.
- **Panel del SDK** (`sdk/tracker-qa.js`, `?tracker_pick=…`): `initManualPickOverlay` valida la firma (Worker del espacio o backend web, 7.7) antes de montar el panel. Modo selector (`click`/`view`): resalta el contenedor bajo el cursor (recorrido de ancestros portado de `analyzeElement`; mantener las dos copias sincronizadas), permite agrandar o achicar la sección y ofrece "cualquier clic acá adentro" o un segundo clic sobre un elemento puntual. El contexto capturado es una lista acotada (unos 30 nodos) de tag, id, clases, atributos `data-*` y texto, nunca HTML crudo ni valores de campos de formulario. Modo escucha (`form-submit`, `storage-change`, `network`, `postmessage`): detecta pasivamente la primera ocurrencia; en `form-submit` frena el envío con `preventDefault` y solo captura nombres de campos. Modo validar: registra `draftEventConfig` y observa el dataLayer. Los tres modos terminan en el mismo popup de confirmación (plantilla fija) antes del POST, que va siempre al Worker del que se cargó el módulo o al origen fijado al construir el SDK (`GTM_AGENT_SDK_API_ORIGIN`, 7.7), nunca a una dirección que traiga el enlace, para que un enlace armado a mano no pueda exfiltrar lo capturado.

### 7.10.1 Evidencia visual al descubrir el elemento, nunca en QA

La foto del elemento (vista amplia con un resaltado) se toma al identificarlo y viaja con el `pending_item` desde su registro. `browser_run_qa_suite`/`run-qa-cycle.ts` no la generan ni la tocan.

- **Camino automático** (`browser_find_element`): con `exactMatch` en modo `'single'`, `captureDiscoveryScreenshot` (`discovery.ts`) inyecta un outline rojo temporal y toma `page.screenshot({ clip })` con 120 px de margen (limitado al viewport). Se guarda en la `QaSession` en memoria (`getSessionDiscoveryScreenshot(sessionId)`). No se captura en `mode: 'pattern'` ni si `boundingBox()` falla; es evidencia best-effort.
- **Camino manual** (`browser_request_manual_pick`, `purpose: 'discover'`): tras marcar sección y elemento hay un tercer paso obligatorio, «Selecciona esto para evidencia», que resalta el elemento, pide un permiso de pantalla (`getDisplayMedia({ video: { displaySurface: 'browser' } })`), detiene el stream apenas obtiene el frame y recorta la zona marcada. Si el permiso se niega, se muestra un error con reintento. `purpose: 'validate'` no pasa por este paso.
- **Sin librerías DOM a imagen** (tipo `html2canvas`): agrandaría el SDK y falla con fuentes externas, imágenes cross-origin e iframes. `getDisplayMedia` es una captura real.
- **La imagen nunca entra al contexto del chat:** viaja como campo hermano de `result` en el POST, se guarda en `element_picks.screenshot` y `GET /api/element-picks/:id` nunca la incluye.
- **Adjuntarla al pending item:** `gtm_register_pending_item` (`API.md` sección 6) acepta `discoverySessionId`/`discoveryPickId`. `resolveDiscoveryScreenshot` (`gtm/discovery-screenshot.ts`) resuelve la foto desde la sesión en memoria o desde `element_picks.screenshot` (comprobando `propertyAlias`) y nunca lanza. Con varios tags que comparten una entidad, se resuelve una vez y se replica.
- **Una sola foto:** `registerPendingItem` la guarda al crear la fila (`pending_items.discoveryScreenshot`, `{ screenshot, capturedAt, source }`) y nunca se reescribe. `listPendingItemsForWorkspace` la excluye; solo `GET .../qa-result` la expone, y de ahí la leen `QaEvidenceView`/`EntityEvidenceDialog`.

### 7.11 Detección de tracking por red (`apps/backend/src/tracking/`)

Responde qué hit real mandó el navegador, a qué plataforma, con qué cuenta, evento y parámetros, de forma declarativa.

**Flujo:** Playwright (página y CDP), `route-interceptor`, `NetworkCall[]`, `tracking/registry.ts` (pre-filtro por host, puntaje y resolución de ambigüedad), hit normalizado (`platform`, `accountId`, `event`, `params`, `confidence`, `mechanism`, `bodyReadable`, evidencia), comparación con el contrato del item (`platformExpectations` o fragmentos clásicos) y resultado del QA con evidencia. La implementación es propia y sin dependencias; toma ideas de Omnibug, PixelTracer, TagScope y OpenTechAnalyzer (MIT), sin copiar código.

**Plataformas:** las 9 del catálogo (12.8). GA4 está verificado con hits reales. Clarity fuera de `/tag/` y el host de Floodlight no están verificados y el provider los reporta con un `problem` explícito.

**Falsos positivos, tres barreras:** (1) pre-filtro por host, aunque un host suelto nunca alcanza; (2) host y path obligatorios más `queryPatterns` por proveedor (el ID con su forma: `G-…`, numérico, etc.); (3) piso de confianza por provider (0,6 por defecto) con umbral de "confirmado" en 0,8, y resolución determinista si dos providers coinciden (mayor confianza, más señales, orden de la lista). `clarity.ms/collect` no se reporta como GA4 y el beacon `ev=microdata` de Meta no es un evento del tag.

**Cuerpo:** `tracking/payload.ts` es el único que lee cuerpos: query y cuerpo fusionados, cuerpo URL-encoded, hits agrupados de GA4 separados por `\r\n` y JSON aplanado con paths (`context.pixel.code`). Si el request quedó abortado (el clic navega y Chromium corta el POST), `bodyReadable=false`: el hit se identifica por URL (plataforma y cuenta) y el veredicto dice que confirmó plataforma e ID pero no pudo verificar evento ni parámetros, en vez de "no disparó".

### 7.12 Referencia por plataforma para quien hace QA (`tracking/providers/*`)

Todo es píxel de navegador. Ninguna plataforma usa CAPI y no se activa ninguna opción de CAPI (en Meta, `optInMetaCAPI` va siempre en `false`).

Base es la etiqueta que inicializa el píxel; evento es la conversión. Todas las bases se disparan en el trigger de Inicialización, salvo que la persona pida acotarlas a una ruta en el chat, en cuyo caso se usa un trigger de Page Path. En el ecosistema Google, la Etiqueta de Google (`googtag`) es la base de GA4, Google Ads y Floodlight, con una por cada ID de destino (`G-`, `AW-`, `DC-`). Ads y Floodlight exigen además la Vinculación de conversiones (`gclidw`), una sola por contenedor.

| Plataforma | Tags de base | Tag de evento | Hit real (host y path) | Claves del hit | Notas para el QA |
|---|---|---|---|---|---|
| GA4 | Etiqueta de Google (`googtag`) con `G-` | `gaawe` | `google-analytics.com/g/collect` (POST) | `tid`, `en`, `ep.*` | un cuerpo puede traer varios hits separados por `\r\n`; un clic que navega aborta el POST (se valida por dataLayer más `validatePayload`) |
| Meta | `cvt_5RM3Q` con `standard` y `standardEventName=PageView` | `cvt_5RM3Q` con `custom` y `customEventName` | `www.facebook.com/tr?id=…&ev=…` (GET) o `POST /tr/` con `multipart/form-data` | `id`, `ev`, `eid`, `cd[...]`, `ud[...]` | User-Agent de Chrome real obligatorio; un Pixel ID inactivo no emite ni setea `_fbp`; `optInMetaCAPI=false` |
| TikTok | `cvt_5TN5N` (plantilla comunitaria `luratic/TikTok`) | `cvt_MRQN8` (plantilla oficial) | `analytics.tiktok.com/api/v2/pixel` (POST JSON) y `/api/v1\|v2/track` | `event`, `context.pixel.code`, `message_id` | el píxel manda `Purchase` para el evento `CompletePayment`; `analytics-ipv6.tiktokw.us` se ignora |
| LinkedIn | `cvt_TB7ZX` con `partnerId` | `cvt_TB7ZX` con `partnerId` y `conversionId` | `px.ads.linkedin.com/collect` y `px.ads.linkedin.com/wa/` | `pid`, `conversion_id`/`trackName` | la conversión se identifica por su ID; sus hits pierden la carrera contra un clic que navega |
| Bing/UET | `baut` con `tagId` y `eventType=PAGE_LOAD` | `baut` con `eventType=CUSTOM` y `customEventAction` | `bat.bing.com/action/0` | `ti`, `evt`, `ea` | la clave del Tag ID es `tagId` (con `uetTagId` GTM descarta el valor sin aviso); `evt=pageHide` se ignora |
| Google Ads | Etiqueta de Google con `AW-` y Vinculación de conversiones (`gclidw`), ambas en Inicialización | `awct` (conversión) o `sp` (remarketing) | `www.googleadservices.com/pagead/conversion/<id>/` y `googleads.g.doubleclick.net/pagead/viewthroughconversion/<id>/` | ID en el path, `en`, `label`, `value` | usar `enableConversionLinker=true` en el tag de conversión |
| Floodlight | Etiqueta de Google con `DC-` y Vinculación de conversiones, ambas en Inicialización | `fls` (ventas) o `flc` (contador) | `fls.doubleclick.net/activityi;src=…;type=…;cat=…` y `ad.doubleclick.net/activity;…` | `src`, `type`, `cat`, `ord`, `dc_pre` | `fls` exige `revenue`, `orderId` y `quantity`: GTM rechaza el create si falta alguno |
| Clarity | `cvt_MQDKZ` con `projectId` | No tiene | `clarity.ms/tag/<projectId>` | `projectId` en el path | los envíos de datos van a `e.clarity.ms/collect` sin el Project ID y se reportan con un `problem` explícito |
| X/Twitter Ads | `cvt_PBZB3` con `pixel_id` | `cvt_5D4TS` con `event_id`/`conversion_id` | `analytics.twitter.com/i/adsct` y `t.co/i/adsct` | `pm`, `events` (JSON), `tw_sale_amount` | la conversión se identifica por su ID de Ads Manager |

**Reglas transversales del QA:** (1) navegador, nunca CAPI; (2) User-Agent de Chrome real, o los vendors suprimen el hit; (3) un clic que navega aborta los POST en vuelo, y los hooks de JS de `tracking/js-hooks.ts` cubren ese caso capturando las llamadas a los SDK; (4) los IDs de prueba tienen que ser de cuentas activas, porque un ID inactivo hace que el vendor descarte el hit sin error; (5) el veredicto por plataforma se declara con `platformExpectations` (plataforma, evento, parámetros y cuenta).

### 7.13 Estilos de etiquetado: SDK, nativo o los dos (`gtm/tagging-style.ts`)

Además del estilo propio (SDK, Custom HTML y `custom.track`), GTM Tracking Agent construye eventos con el estilo nativo de GTM: la etiqueta de la plataforma disparada por los triggers de Tag Manager (Click All Elements o Just Links con selector CSS o condiciones de Click Text/ID/Classes, Form Submission, Element Visibility, Scroll Depth, History Change, Timer, Page View/DOM Ready/Window Loaded con condiciones de Page Path/URL, o un Custom Event que el sitio ya empuja).

- **Estilos admitidos por propiedad** (`gtm_properties.tagging_styles`: `["sdk"]`, `["native"]` o `["sdk","native"]`; por defecto `["sdk"]`). El estilo se elige por evento. Con un solo estilo admitido, el chat lo usa sin preguntar. Con los dos, llama a `gtm_detect_tagging_style` y sigue cómo están hechos los eventos parecidos, o pregunta una vez en lenguaje simple (`buildTaggingStyleLine`, `ai/chat-system-prompt.ts`, que agrega `NATIVE_TAGGING_GUIDE` solo si alguna propiedad activa admite `native`).
- **Sugerencia:** `analyzeTaggingStyle` lee la versión publicada. Sugiere `native` si hay etiquetas de plataforma con triggers nativos y nada del SDK, los dos estilos si conviven y `sdk` en el resto. Se muestra en «Etiquetado» y nunca se aplica sola.
- **SDK:** un único punto de decisión, `needsTrackingSdk(record, property)` (`gtm/container-roles.ts`), aplicado por `getSdkRoleGate`/`getTrackingSdkRoleStatus` (`gtm/tracking-sdk-hub.ts`): solo un constructor confirmado (12.5) que admite `sdk` lleva el SDK. Un constructor confirmado solo nativo devuelve `not-needed`. `installAndPublishTrackingSdk`, `getTrackingSdkStatus`, `ensureTrackingSdkInstalled` y la tool `gtm_ensure_tracking_sdk_installed` aplican la misma regla sin tocar GTM cuando no corresponde. Solo acota la excepción del SDK; su flujo de publicación no cambia.
- **Alta:** el paso «¿Qué hace este contenedor?» pregunta también la forma de etiquetar, prellenada con la sugerencia y con al menos una obligatoria. Se manda en el mismo `PUT .../container-role` (`taggingStyles`), que la guarda antes que los roles y antes de decidir el SDK, así que un contenedor solo nativo nunca lo recibe al conectarse. Cambiar los estilos de un constructor confirmado de forma que gane o pierda el SDK exige `approver`+ (en ese `PUT` y en `POST .../tagging-styles`); ganarlo dispara la instalación proactiva en segundo plano.
- **Triggers nativos:** `gtm/native-triggers.ts` valida y traduce la config (`assertValidTriggerConfig`, `triggerConfigToPayload`): tipo normalizado al valor de la API (`click`, `linkClick`, `formSubmission`, `elementVisibility`, `scrollDepth`, `historyChange`, `timer`); condiciones con tipos de `Condition.ConditionType` y `arg0` siempre `{{variable}}`; selectores CSS no vacíos, de hasta 500 caracteres, sin saltos de línea ni `<`, `{`, `}` o `javascript:`; `autoEventFilter` solo en Link Click, Form Submission y Timer; `waitForTags`/`checkValidation` solo en Link Click y Form Submission; Timer, Element Visibility y Scroll Depth con campos propios. `uniqueTriggerId` y `parameter` crudo no se aceptan del modelo. Las variables integradas que usan las condiciones se habilitan solas; para las que lee la etiqueta está `gtm_enable_built_in_variables` (lista cerrada `BUILT_IN_VARIABLES`).
- **Sin Custom HTML en una propiedad solo nativa** (`assertTagAllowedForTaggingStyles`).
- **QA:** `resolveQaSpecTaggingStyle` (`gtm/tagging-style-qa.ts`) exige `platformExpectations` con `event` (o `networkMatchAll`) y prohíbe `eventConfig` en un evento nativo. El runner descarta cualquier `eventConfig` de un item nativo, no espera el motor del SDK y el veredicto sale del hit normalizado (7.11).
- **Catálogo y Monitoreo:** `catalog/reconcile.ts` toma el nombre del evento de la etiqueta (`extractTagEventName`) y guarda la condición completa del trigger (`filter` y `autoEventFilter`).
- **Stape:** el camino `agent` admite `gtm_built_in_variable.create` (edita el workspace, nunca publica); `remove`/`revert` quedan fuera.
- **Sin verificar contra un contenedor real:** los nombres de parámetros de Element Visibility y Scroll Depth (`selectorType`, `elementSelector`/`elementId`, `firingFrequency`, `onScreenRatio`, `verticalThresholdsPercent`…), que GTM acepte el tipo en lowerCamel en todos los casos, el argumento `types` de `gtm_built_in_variable.create` en Stape y un QA de punta a punta de un evento nativo.

### 7.14 Validación en vivo de lo publicado («Volver a validar», validación automática y «Corregir»)

Código en `apps/backend/src/catalog/validation/`. Responde si el evento publicado sigue funcionando en el sitio real.

- **Sin GTM.** No crea versiones ni usa environments: `runLiveCheck` (`browser/runner.ts`) corre la misma suite que el QA con `live: true`, que no intercepta `gtm.js`, así que la página carga el contenedor publicado. Mismas guardas de navegación y SSRF. El navegador se cierra al terminar.
- **Qué se repite.** Las interacciones del `qa_spec` del pending item aprobado que enlaza el catálogo. Eventos del SDK: dataLayer (`custom.track`/`ecommerce.track` más `event_name`). Eventos nativos: el hit de red de la plataforma (`platformExpectations`).
- **Motivo en lenguaje simple** (`live-check.ts`, `explainLiveFailure`), por ejemplo «El elemento ya no existe en la página o cambió». Sitio caído, bloqueo de bots o evento sin prueba guardada quedan como `unavailable` y no cambian el estado. La evidencia (página, eventos vistos, hits, errores, detalle técnico) se guarda aparte.
- **Concurrencia.** Una validación a la vez, con una pausa entre páginas (`CATALOG_VALIDATION_DELAY_MS`, 3 s por defecto). Comparte con el QA de Pendientes el candado `browser/browser-lock.ts`, y el QA tiene prioridad.
- **Programación.** Frecuencia por propiedad con excepción por evento (1, 6, 12 o 24 h; 24 h por defecto). Solo mientras la app está abierta: el vencimiento se calcula desde el último intento, así que tras días cerrada se valida una vez cada evento. Una caída nueva en GA4 dispara una validación inmediata; si pasa, el estado queda «Activo» con aviso de posible falsa alarma.
- **Avisos.** Al fallar: estado «Fallido», contador en el menú y aviso en el Catálogo, y un correo por racha de fallos (`notify.ts`, preferencia `notifyValidationFailures`, destinatarios con `notifications/property-recipients.ts`). No se avisa mientras el evento se corrige.
- **«Corregir».** Abre el chat con el contexto del evento (`correction.ts`) y lo marca «Pendiente». El modelo arregla en un workspace y registra; el cambio pasa por Pendientes, QA y Aprobación. Nunca se publica desde acá (`.claude/rules/security.md`). Tras publicar la corrección, la siguiente vuelta la valida en el sitio y cierra el «Pendiente».
- **Sin tráfico real** (`browser/live-traffic-guard.ts`). Cada hit de plataforma (GA4, Google Ads, Floodlight, Meta, TikTok, LinkedIn, X, Bing, Clarity, y los `/g/collect` servidos desde otro dominio) se captura con su cuerpo y se aborta antes de salir. Las librerías (`gtm.js`, `gtag/js`, `fbevents.js`, `bat.js`…) sí cargan. `sendBeacon` se reemplaza por `fetch` con `keepalive` para que pase por la misma intercepción, y los service workers se bloquean.
- **Sin efectos en el sitio.** Todo request que no sea GET/HEAD/OPTIONS se aborta y queda en la evidencia. Si el evento no llegó y hubo un envío bloqueado, el resultado queda «sin resultado» con el pedido de revisarlo a mano. Siguen pudiendo tener efecto los GET con efectos en el servidor, las WebSockets y el registro de la visita en los logs del sitio.
- **«Corrección publicada».** Al abrir «Corregir» se guarda la huella de la etiqueta y el trigger del evento (`catalog/config-fingerprint.ts`, `correction_baseline`). `reconcile.ts` guarda la huella de cada publicación (`config_fingerprint`). La corrección cuenta como publicada solo si esa huella cambió.

## 8. `quick_preview` como pre-chequeo gratuito

### 8.1 Por qué no sirve para QA de navegador completo

`quick_preview()` devuelve `containerVersion`, `compilerError`, `syncStatus` y `newWorkspacePath`, sin ningún token de autorización. No borra el workspace.

### 8.2 Dónde aporta valor

Como paso 0 antes de gastar una versión real: atrapa errores de compilación sin consumir el workspace ni tocar el historial de versiones.

### 8.3 Flujo de dos etapas

```mermaid
flowchart TD
    S0["ETAPA 0: gtm_quick_preview_check()<br/>(sin versión real)"]
    S0 --> C0{"¿compilerError?"}
    C0 -- Sí --> R0["Reportar de inmediato<br/>sin avanzar"]
    C0 -- No --> S1a["gtm_get_workspace_status()<br/>+ sync/resolve_conflict si aplica"]
    S1a --> S1b["gtm_create_version()<br/>versión de intento"]
    S1b --> S1c{"¿Existe versión<br/>de intento anterior?"}
    S1c -- Sí --> S1d["gtm_delete_version()"]
    S1c -- No --> S1e
    S1d --> S1e["gtm_bind_qa_environment()"]
    S1e --> S1f["browser_run_qa_suite()"]
```

Nunca hay más de una versión de intento visible a la vez.

### 8.4 Las versiones de intento aparecen en GTM y se limpian

`gtm_create_version()` crea un `ContainerVersion` real que aparece en Versions de la UI de GTM. Orden obligatorio: crear la nueva, mover el environment a la nueva y solo entonces borrar la anterior, porque no se puede borrar una versión que el environment de QA todavía referencia.

Nombres:

- `agent-qa-{timestamp}`: intentos de prueba, se borran al final del ciclo. El panel de Aprobación nunca publica una versión con ese prefijo.
- `agent-published-{fecha}-{resumen}`: la versión publicada, que queda en el historial.

## 9. Concurrencia entre workspaces

### 9.1 Por qué ocurre

Cada publicación hace avanzar la versión base del contenedor. Otro workspace abierto queda desincronizado, y publicarlo sin sincronizar puede sobrescribir cambios o generar conflictos.

### 9.2 Flujo obligatorio antes de cualquier `create_version`

```
gtm_get_workspace_status(workspaceId)
   ├─ inSync? → continuar
   └─ No → gtm_sync_workspace(workspaceId)
             ├─ sin conflictos → continuar
             └─ con conflictos → gtm_resolve_conflict() por cada uno:
                  - si el agente modificó esa entidad: favor 'workspace'
                  - si el agente nunca la tocó (cambio externo):
                    favor 'latest' y reportar a la persona
```

`gtm_create_version` comprueba `getWorkspaceStatus` al principio: con conflictos de merge sin resolver lanza `AppError('VALIDATION_ERROR', ...)` y nunca llega a `client.createVersion`. No depende de que el modelo siga el flujo.

## 12. Soporte multi-contenedor

### 12.1 Registro de propiedades

Cada contenedor conectado es una propiedad de `gtm_properties` (esquema en `DATABASE.md`). Columnas principales: `alias`, `account_id`, `container_id`, `container_public_id` (el `GTM-XXXX`), `credentials_ref` (`stape` en escritorio), `organization_id`, `active_workspace_id`, `qa_environment_id`, `base_url`, `description`, `tagging_styles`, `sdk_origin`, `tracking_sdk_tag_id` y `disconnected_at`. Un índice único parcial impide el mismo contenedor en dos propiedades conectadas.

- **Alta** (`POST /api/gtm-onboarding/setup`, `gtm/onboarding-routes.ts`): con la conexión de Stape de la persona lee cuentas y contenedores (`GET /api/gtm-onboarding/accounts` y `.../accounts/:accountId/containers` alimentan los selectores), exige que su cuenta de Google tenga acceso al contenedor, resuelve el `publicId`, registra la propiedad (`registerProperty`), da a quien la conectó acceso `admin` (`grantPropertyAccess`) e instala el SDK en segundo plano (7.7). En escritorio no se otorgan permisos de GTM a nadie. La cuenta de GTM en sí no se puede crear por API.
- **Crear un contenedor nuevo** dentro de una cuenta existente: `POST /api/gtm-containers` (`gtm/container-routes.ts`). Es HTTP y no una tool `gtm_*`, porque las tools aplican el RBAC por `propertyAlias` y antes de crear el contenedor no existe propiedad; la ruta exige rol de administración de la organización (`requireOrgAdmin()`, `lib/authorize.ts`). Las rutas de alta usan el mismo gate.
- **Dominio del sitio** (`base_url`): obligatorio al conectar y validado como URL. Es el valor por defecto que `buildSystemPrompt` pasa al modelo para el `baseUrl` de las tools de navegador, nunca una restricción: la persona puede indicar otra URL para una tarea puntual. Se edita con `POST /api/properties/:propertyAlias/base-url` (`editor`+).

### 12.2 El contrato de evento entre contenedores

Cuando un evento se emite en una propiedad y se escucha en otra, el chat presenta un contrato explícito antes de crear nada (emisor, receptor, evento, parámetros y mecanismo, por ejemplo `dataLayer.push()` cuando ambos contenedores cargan en la misma página). El contrato se guarda en `event_contracts` (`DATABASE.md`; `mechanism`: `dataLayer`, `postMessage` o `server_side`).

**Confirmación humana, no una tool de chat.** `POST /api/event-contracts` (`gtm/event-contracts-routes.ts`) es la única forma de registrar un contrato; el modelo solo lo presenta como texto (`gtm/contracts.ts`). Exige `approver`+ sobre ambas propiedades y valida que `emitterItemId`/`receiverItemId` pertenezcan a la propiedad indicada. Interfaz: `event-contract-dialog.tsx`, botón «Declarar contrato de evento» en el panel de Aprobación, visible para `approver`+.

### 12.3 QA cruzado

Se cargan ambos snippets de GTM en la misma sesión de navegador y el interceptor elige el environment por el `id` de la query string:

```javascript
await page.route('**://www.googletagmanager.com/gtm.js*', async (route) => {
  const url = new URL(route.request().url());
  const containerId = url.searchParams.get('id');
  const envConfig = containerId === propertyA.gtmId ? propertyA.qaEnv : propertyB.qaEnv;
  url.searchParams.set('gtm_auth', envConfig.authorizationCode);
  url.searchParams.set('gtm_preview', `env-${envConfig.environmentId}`);
  await route.continue({ url: url.toString() });
});
```

- `POST /api/properties/:propertyAlias/pending-items/run-qa` (`qa/routes.ts`) busca por item `findConfirmedContractForItem()` (`gtm/contracts.ts`), que devuelve el contrato solo si `emitterItemId` y `receiverItemId` están completos. Con contrato, crea también una versión de la propiedad pareja y exige `editor`+ sobre ella, porque correr el QA en un lado cambia GTM del otro.
- El trabajo de QA encolado lleva un `pairedItem` opcional con la propiedad, el pending item y la versión del otro lado.
- `runQaCycleForItem` (`qa/run-qa-cycle.ts`), con `pairedItem`, liga el environment de las dos propiedades, resuelve el `publicId` de cada contenedor (`resolveContainerPublicId()`, el `id` de `gtm.js?id=GTM-XXXXXXX`) y llama a `runPairedQaSuite()` en vez de `browser_run_qa_suite`.
- `runPairedQaSuite` corre emisor y receptor en una sola página compartida, porque el receptor tiene que ver el `dataLayer.push()` del emisor. Devuelve dos `QASuiteResult` independientes (uno por pending item) que comparten `sessionId`.
- Sin `pairedItem`, el QA corre como siempre sobre una sola propiedad.

Verificar el hit de red específico del receptor sobre la sesión compartida se hace con `browser_get_network_calls`.

### 12.4 Aprobación y publicación independientes por propiedad

Dos registros de aprobación distintos y dos llamadas a `gtm_publish_version()`. El panel sugiere publicar primero el emisor sin bloquear otro orden: un receptor publicado antes queda inerte hasta que el emisor esté en producción.

**Solo pasan los aprobados.** `POST /api/properties/:alias/versions` del panel de Aprobación ejecuta `syncPauseState` (`approval/publish-split.ts`) antes de versionar: los tags gestionados sin QA aprobado quedan pausados con la razón automática (`AUTO_PAUSE_REASON`). Nunca se bloquea la publicación, solo se pausa lo no aprobado. `syncPauseState` solo quita pausas con esa razón exacta, nunca una pausa humana. El catálogo (`catalog/reconcile.ts`) omite tags pausados, enlaza la evidencia al último pending item aprobado (`getMostRecentApprovedPendingItemForEntity`) y pasa a `rolled_back` una fila activa cuyo tag queda pausado en una publicación nueva. Nada vuelve a encolar QA solo; «Ejecutar» re-corre `pending`, `in_review` y rechazados (limpia `rejectedAt`). La cola de Aprobación muestra solo lo listo para publicar (`isReadyForApprovalQueue`), y el diálogo previo lista el estado real de cada fila (Agregado, Editado, Eliminado, Pausado; `lib/publish-outcome.ts`, `publish-confirm-dialog.tsx`).

**Publicación parcial: lo no marcado termina pausado, en el servidor.** Con «Publicar seleccionados», por cada tag del workspace: si ya está publicado y activo con la misma configuración, no se toca; si no, solo pasa activo si está marcado y aprobado; todo lo demás que cambió queda pausado con la razón automática, tenga o no pending item. Sin selección, los tags gestionados sin pending item se publican, porque nunca necesitaron QA. No se pueden pausar las eliminaciones ni los cambios de triggers y variables, que viajan siempre porque GTM versiona el workspace completo; la pantalla lo explica. Falla cerrado, sin crear versión ni tocar el workspace: (a) si con selección no se puede leer la versión publicada (un contenedor que nunca publicó cuenta como «todo nuevo»); (b) si hay un tag activo y cambiado que GTM Tracking Agent no gestiona, porque no puede pausarse sin tomarlo como propio; el error nombra los tags. Las pausas se piden a la vez (con la concurrencia acotada de 2.3) y un fallo se propaga. `POST /publish` vuelve a comprobar sobre la versión real, antes de crear el registro de aprobación, que no tenga tags activos rechazados ni con validación pendiente (`isApprovedForPublish`). No cambia quién publica ni la verificación del `approvalRecordId`.

### 12.5 Política de ubicación de tags por tipo

Un sitio puede repartir el trabajo entre varios contenedores: uno que arma y empuja los eventos y otro que los escucha y los envía a las plataformas, o todo en uno solo. La fuente de verdad es el rol de cada propiedad.

#### Roles y alcance de los contenedores

Tablas `gtm_property_roles` y `gtm_property_relations` (`DATABASE.md`); lógica en `gtm/container-roles.ts`.

- **Roles no exclusivos:** `builder` (constructor: arma los eventos con Custom HTML, el `EventConfig` del SDK o triggers nativos y los empuja al dataLayer) y `tracking` (distribuidor: escucha esos eventos y los manda a GA4, Meta, Ads y demás; recibe de N constructores, que pueden ser la misma propiedad). Una propiedad puede tener uno, los dos o ninguno (no gestionada). Sin confirmación de una persona (`role_confirmed_at`, `confirmed_by`) no tiene roles.
- **Alcance:** `domain` (el host y todos sus subdominios), `subdomain` (`shop.tusitio.com` o `*.tusitio.com`) o `routes` (un host y patrones como `/checkout` exacta o `/cuenta/*`). Gana el más específico: rutas, después subdominio, después dominio (`mostSpecificForUrl`).
- **Regla:** en una ruta hay a lo sumo un constructor. Dos constructores con el mismo tipo de alcance que se pisan son un conflicto: `setContainerRole` lo rechaza al guardar y `GET /api/organizations/active/container-roles` lista los que existan. Tipos distintos conviven.
- **SDK:** se instala solo si `needsTrackingSdk(record, property)` (7.13). Sin rol confirmado devuelve `role-not-confirmed`; confirmado sin roles, `not-managed`; solo tracking, `not-needed-hub` o, si ya lo tiene publicado, `installed-on-hub` (solo aviso: se quita por el flujo normal). Ganar o perder el rol de constructor, cambiar su alcance o, siendo constructor, ganar o perder el estilo `sdk`, exige `approver`+ y, al ganarlo, dispara la instalación proactiva en segundo plano.
- **Detección** (`gtm/container-detection.ts` y `browser/container-scan.ts`): abre el sitio (portada y hasta 3 rutas enlazadas, con las guardas de navegación y SSRF del QA) y anota por ruta los `GTM-XXXX` (`gtm.js?id=` y `window.google_tag_manager`) y los IDs de destino que reciben hits, con los analizadores de 7.11. Para las propiedades agregadas lee su versión publicada y su workspace activo (solo lectura): Custom HTML que arma eventos sugiere constructor, tags de plataforma sugieren tracking, ambos sugieren los dos, y un contenedor solo en el sitio se sugiere como constructor. Alcance sugerido: dominio si carga en todas las páginas revisadas, rutas si no. **Solo sugiere y la persona confirma los roles y elige qué gestiona GTM Tracking Agent.** Lo detectado y no agregado se muestra como «Detectado en el sitio, no gestionado por GTM Tracking Agent», nunca se pide conectarlo ni darle acceso y solo sirve para avisos. Un destino detectado se agrega con un clic humano («Gestionar con GTM Tracking Agent», que registra la conexión como en Plataformas, `SECURITY.md` §24).
- **Destinos con alcance:** cada conexión de `platform_consents` tiene su alcance (`null` es todo el alcance del contenedor que la envía). Se permiten varias conexiones de la misma plataforma con IDs distintos. Mandar el mismo evento a destinos distintos es normal y no se avisa. El único aviso, suave y sin bloquear, es el mismo ID de destino recibiendo desde dos contenedores en alcances que comparten alguna ruta (`findDuplicateDestinations`) o, en la detección, un contenedor no gestionado cargando en una ruta donde sale un ID gestionado.
- **Chat y QA:** `buildPlacementLine` (`ai/chat-system-prompt.ts`) lista roles, alcance y relaciones de las propiedades elegidas: el evento va en el constructor cuya ruta lo cubre y los tags de plataforma en los tracking que reciben de él. El QA usa una URL dentro del alcance. `gtm_get_platform_status` devuelve todas las conexiones de cada plataforma con su alcance. Es orientación del prompt y datos de la tool: el QA no rechaza por sí mismo una URL fuera del alcance.
- **Pares heredados:** `tag_placement_policies`/`tag_placement_policy_pairs` siguen legibles y la tarjeta de Ajustes sigue funcionando. Guardar un par suma constructor y tracking a los roles de cada propiedad y la relación entre ambas (`syncPairsIntoContainerRoles`). Lectura con cualquier sesión con organización activa; escritura con `requireOrgAdmin()` (`gtm/tag-placement-routes.ts`).

### 12.6 "Knowledge": vocabulario global de eventos y parámetros

Knowledge es un vocabulario de la organización (no por propiedad) de hasta `MAX_KNOWLEDGE_EVENTS` eventos y `MAX_KNOWLEDGE_PARAMETERS` parámetros (`gtm/knowledge.ts`, 55 y 32), cada uno con nombre y descripción de cuándo usarlo. Funciona como un tracking plan para que todas las propiedades usen los mismos nombres. Es independiente de `event_contracts` y de `published_events_catalog`, que registran lo ya publicado: el modelo consulta el catálogo (`gtm_query_catalog`) para saber qué existe y lee Knowledge (en el system prompt) para saber cómo nombrar algo nuevo. Tablas `knowledge_events` (con `protection_level`, ver 12.7), `knowledge_parameters` (con `type`) y `knowledge_event_parameters` (`DATABASE.md`).

- **`knowledge_parameters.type`:** selector de negocio, no de programación: `text`, `number`, `currency`, `date`, `product_list` (la estructura `items` de ecommerce). Es nullable. La etiqueta en español está duplicada a propósito en `apps/frontend/lib/knowledge-parameter-type.ts` y en `ai/chat-system-prompt.ts`.
- **Edición solo desde la interfaz.** No hay tool MCP de escritura; el chat solo lee. `GET /api/organizations/active/knowledge` (cualquier sesión con organización activa) y `POST`/`PUT`/`DELETE` por evento o parámetro (`requireOrgAdmin`, `gtm/knowledge-routes.ts`). `POST` rechaza al llegar al tope. `PUT`/`DELETE` filtran por `id` y `organizationId` dentro del `WHERE`, para que un id de otra organización nunca se modifique.
- **Sin nombres duplicados en la organización:** `assertNoDuplicateName` compara sin distinguir mayúsculas y, en `PUT`, excluye la propia fila. `knowledge-panel.tsx` repite el chequeo en vivo como ayuda visual; el backend es la fuente de verdad.
- **Cada evento elige qué parámetros globales lleva** (`knowledge_event_parameters`, PK `event_id`+`parameter_id`, `organization_id` denormalizado). `addEventParameter`/`removeEventParameter` verifican que ambos pertenezcan a la organización (`assertBelongsToOrg`). `ON DELETE CASCADE` limpia las asociaciones al borrar un evento o un parámetro. `listKnowledge` embebe los parámetros en cada evento (`events[].parameters`).
- **Interfaz** (`components/knowledge-panel.tsx`): pestañas «Eventos» y «Parámetros» con el conteo (`x/MAX`), buscador en cada una y chips de tipo solo en Eventos (Todos, Personalizado, Estándar, Ecommerce). Un único botón flotante «Agregar» abre el diálogo de la pestaña activa. Al editar un evento, una vista «Parámetros» permite asociar o desasociar cada parámetro global con un `Checkbox` y marcar «Opcional» por fila. Los parámetros nuevos se crean siempre en su pestaña. Las descripciones usan un textarea con contador de 50 caracteres.
- **`gtm_properties.description`:** texto libre sobre qué tipo de sitio es cada propiedad, para aplicar el vocabulario global a cada sitio sin eventos específicos por sitio. Se edita con `POST /api/properties/:propertyAlias/description` (`editor`+) y nunca es obligatorio.
- **Inyección en el system prompt** (`buildSystemPrompt`): `runChatTurn` carga el Knowledge de la organización activa y arma un bloque con eventos y parámetros, independiente de qué propiedades estén activas. La `description` de cada propiedad se suma a su línea. El modelo usa este vocabulario como base y solo crea uno nuevo si ninguno encaja. `formatKnowledgeParameterLine` agrega entre paréntesis el `type` en español y `opcional` cuando `isOptional` es `true` para ese evento (por ejemplo `- value (moneda, opcional): ...`). Un evento sin parámetros muestra `(sin parámetros)`. `stripExampleSentence` corta la frase «Ejemplo: ...» de cada descripción solo en ese bloque.

### 12.7 Seed automático al crear la organización (`gtm/knowledge-seed.ts`)

Toda organización nueva arranca con el vocabulario cargado: **55 eventos** (17 Personalizados, 13 Estándar GA4, 15 Ecommerce GA4, 7 SaaS/Suscripciones y 3 Adicionales) y **32 parámetros únicos** (incluye las propiedades de usuario `user_id`, `login_status` y `customer_type`, sembradas sin asociar a ningún evento). El bloque `items[]` de ecommerce se representa con sus parámetros sueltos (`item_id`, `item_name`, `item_category`, `price`, `quantity`), porque Knowledge no modela arrays anidados.

- **Protección en 3 niveles** (`knowledge_events.protection_level`): `'ecommerce'` (los 15 de Ecommerce GA4) no se editan ni se borran; `'standard'` (los 13 de Estándar GA4) se editan pero no se borran; `'custom'` (el resto y todo lo que cree la organización) es libre. `updateKnowledgeEvent`/`addEventParameter`/`removeEventParameter`/`setEventParameterOptional` bloquean solo `'ecommerce'`; `deleteKnowledgeEvent` bloquea `'ecommerce'` y `'standard'`. La interfaz muestra un candado en lugar de los botones que no aplican.
- **Opcionalidad por evento** (`knowledge_event_parameters.is_optional`): pertenece al par evento y parámetro (`value` es opcional en `generate_lead` y obligatorio en `purchase`). Se edita con `PUT /api/organizations/active/knowledge/events/:eventId/parameters/:parameterId` (`setEventParameterOptional`).
- **Protección de un parámetro:** `isProtectedForEcommerce` es verdadero si el parámetro es obligatorio (`is_optional = false`) en algún evento `'ecommerce'`. Se calcula en cada lectura, nunca de una lista fija. En el seed quedan protegidos `item_category`, `price`, `currency`, `value`, `transaction_id`, `shipping_tier`, `payment_type`, `promotion_id`, `promotion_name` e `item_list_name`; no lo están `item_id`/`item_name` (uno de los dos basta) ni `quantity`. Un parámetro protegido es de solo lectura completo (nombre, descripción y tipo) y no se borra.
- **Topes exactos:** `MAX_KNOWLEDGE_EVENTS = 55` y `MAX_KNOWLEDGE_PARAMETERS = 32`, así que la organización nueva arranca con el tope lleno. Para agregar algo hay que borrar antes un evento o parámetro `'custom'`.
- **Enganche:** en escritorio, `provisionLocalUser` (`lib/desktop-auth.ts`) crea la organización local de la persona y llama a `seedDefaultKnowledgeForOrganization`. Sin backfill de organizaciones existentes.
- **Tres inserciones masivas** (parámetros, eventos y asociaciones), sin las validaciones por fila: los datos son fijos y los valida una prueba estática (`tests/gtm.knowledge-seed.test.ts`: nombres únicos, conteos exactos, toda referencia resuelve).
- **Modo demo** (`apps/frontend/lib/demo-data.ts`): trae una muestra chica (2 eventos ecommerce, 2 standard, 2 custom y 11 parámetros, con `isOptional` igual al seed) para poder mostrar la protección.

### 12.8 Destinos por plataforma

El tag de evento (`EventConfig` del SDK o etiqueta nativa) necesita tags que consuman el dataLayer y lo manden a las plataformas. El flujo de destinos crea esos tags hacia las plataformas que elija la persona, resuelve la plantilla y la etiqueta base cuando faltan y deja todo en Pendientes y Aprobación (nunca publica). Tools: `gtm_create_variable`, `gtm_list_templates`, `gtm_ensure_template_installed` y `gtm_get_platform_status` (firmas en `API.md`). El gate de las plantillas está en `SECURITY.md` §24.

- **Catálogo de 9 plataformas** (`gtm/platform-catalog/`): `ga4`, `google_ads`, `floodlight`, `meta`, `tiktok`, `bing` (UET), `clarity`, `linkedin` y `x_ads`, más `custom`. Cada entrada describe su base (`requirement`: `always`/`recommended`/`none`, `tagType`, `kind`: `native`/`gallery`/`custom-html`, `triggerType`, `idKind`, `nameHint`), sus tags de evento y un `sourceUrl`. Todas las bases van en `INIT`. Cualquier otra plataforma va por Custom HTML con el snippet oficial que da la persona. Los eventos nativos están en `PLATFORM_NATIVE_EVENTS` (`native-events.ts`), los datos que se piden en `PLATFORM_INPUTS` (`inputs.ts`) y el modo del nombre de evento en `PLATFORM_EVENT_NAME_MODE` (`naming.ts`). El catálogo es la única fuente de verdad de tipos y campos.
- **Una base por destino, cada una con su ID:** GA4 con `G-`, Google Ads con `AW-`, Floodlight con `DC-`; nunca un Google Tag combinado con varios destinos. Clarity es solo base. Meta, TikTok, Bing/UET, LinkedIn y X necesitan su base para que sus eventos funcionen.
- **Conversion Linker único por contenedor:** se asegura cuando se crean tags de conversión de Google Ads o Floodlight.
- **Plantillas oficiales de la galería** (`gtm/template-install.ts`): `listContainerTemplates`, `detectTemplate` e `installGalleryTemplate` (idempotente). La detección es por `galleryReference.owner` y `repository`, nunca por nombre. La instalación usa `import_from_gallery` con `acknowledgePermissions: true` y registra el `gallerySha`. `agent_managed_entities.entity_type` admite `'template'`. La única plantilla comunitaria es la base de TikTok (`luratic/TikTok`, fijada por `sha`, `SECURITY.md` §24).
- **Consentimiento humano como gate** (`gtm/platform-consents.ts`, tabla `platform_consents`): el agente solo instala si existe un registro vigente por `(property_alias, platform, platform_id)` creado por una acción humana: el alta de la conexión en el detalle de la propiedad, Plataformas (`POST /api/properties/:alias/platform-consents`, `editor`+). Se edita por id (`PATCH`: plataforma, ID y alias) y se revoca por id (`DELETE`); leer exige `viewer`+. Puede haber varias conexiones de la misma plataforma, y el alias tiene un tope de 10 caracteres. El chat no da de alta plataformas: solo elige conexiones existentes por alias (`Enviar a: <alias>`). `assertPlatformConsent` falla cerrado con `VALIDATION_ERROR`. Revocar solo marca `revoked_at` y no toca GTM.
- **Estado por plataforma** (`gtm/platform-status.ts`, tool `gtm_get_platform_status`, solo lectura): consentimiento, plantilla y etiqueta base creada y publicada. Estados: `no-consent`, `template-missing`, `not-installed`, `installed-not-published`, `installed`. La base se reconoce por su nombre (`nameHint`) o por tipo y prefijo del ID, así que un rename a mano no la pierde, y siempre se verifica contra GTM.
- **Variables de Data Layer** (`gtm_create_variable`): `type: 'v'`, `parameter: [{key:'name', value:'event_data.<parámetro>'}, {key:'dataLayerVersion', value:'2'}]`, movida a la carpeta del agente y registrada en `agent_managed_entities`. Son las `{{DataLayer - x}}` con las que las plantillas leen los datos del evento.
- **Parámetros anidados:** `gtmParameterSchema` (`mcp/server.ts`) es recursivo y `GtmParameter` admite `list`/`map`, necesarios para `eventParameters` de GA4 y los campos de plantillas. La normalización de `html` aplica solo al `html` de nivel superior de un tag.
- **Canonicalización de `eventParameters`:** al escribirlos en un tag `gaawe`, GTM devuelve el campo como `eventSettingsTable` (list de map con `parameter`/`parameterValue`). Leer un tag no puede asumir la forma exacta que se escribió.
- **Interfaz** (`components/partners-panel.tsx`, `partners-summary.tsx`): el detalle de la propiedad tiene un indicador **Plataformas** que abre la tabla de conexiones (Plataforma, Alias, ID) con alta, edición y eliminación. El alta es el acto de consentimiento. El estado real en GTM se muestra con los niveles de `platform-status`. El QA de humo de las etiquetas base usa `browser/qa-checks.ts` (`waitForNetworkMatch`, ver `TESTING.md`).

#### Base, inputs y eventos nativos por plataforma

En `PLATFORM_INPUTS`, `forEvents: true` marca el dato que solo necesita el tag de evento y se pide al armar una conversión.

| Plataforma | Base | Inputs | Nombre del tag | Eventos nativos | Fuente |
|---|---|---|---|---|---|
| GA4 (`ga4`) | `googtag`, ID `G-` (`recommended`) | `measurementId` | `GA4 - Ecommerce - <evento>` / `GA4 - Custom - <evento> - <sección>`, evento en snake_case | 36 recommended events (purchase, add_to_cart, begin_checkout, view_item, sign_up, generate_lead, search, login…) por `{{DataLayer - event_name}}`. `currency`, `value`, `transaction_id` e `items` obligatorios en `purchase`/`refund` | `support.google.com/analytics/answer/9267735` |
| Google Ads (`google_ads`) | `googtag`, ID `AW-` (`always`) y `gclidw` | `conversionId` y `conversionLabel` (`forEvents`); `value`/`transaction_id`/`currency` salen del dataLayer | `Google Ads - <evento>` (el tag `awct` no tiene campo de nombre) | Ninguno: conversionId más conversionLabel. Remarketing con `sp` | `support.google.com/tagmanager/answer/6105160` |
| Floodlight (`floodlight`) | `googtag`, ID `DC-` (`always`) y `gclidw` | `advertiserId`; `activityGroupTag` y `activityTag` (`forEvents`) | `Floodlight - Counter` (`flc`) / `Floodlight - Sales` (`fls`) | Ninguno: advertiser ID, activity group tag y activity tag | `support.google.com/tagmanager/answer/6107168` y `/6107160` |
| Meta (`meta`) | `facebook/GoogleTagManager-WebTemplate-For-FacebookPixel` (`always`) | `pixelId` | `Meta - <evento>`; nativo tal cual, custom en PascalCase | 17 standard events (Purchase, AddToCart, InitiateCheckout, Lead, CompleteRegistration, Search, ViewContent, Subscribe…). En Purchase `currency` y `value` son obligatorios | `developers.facebook.com/docs/meta-pixel/reference` |
| TikTok (`tiktok`) | `luratic/TikTok` con el Pixel ID en `id`; eventos con `tiktok/gtm-template-pixel` | `pixelId` | `TikTok - <evento>`; la plantilla mapea GA4 a TikTok (`purchase` a CompletePayment, `sign_up` a CompleteRegistration…) | 21 nombres de `ValidEvents` (Purchase, CompletePayment, PlaceAnOrder, ViewContent, AddToCart, SubmitForm, Subscribe, ClickButton…) | `github.com/tiktok/gtm-template-pixel`, `ads.tiktok.com/resources/help/article/standard-events-parameters` |
| Bing/UET (`bing`) | `baut` (`always`) | `uetTagId` (se escribe en la clave `tagId`) | `Microsoft - <evento>`, nombre por `event_action` en PascalCase | Sin enum obligatorio; UET documenta 23 valores de `event_name` | `learn.microsoft.com/advertising/msa-help/hlp_ba_conc_uet_parameters_table` |
| Clarity (`clarity`) | `microsoft/clarity-gtm-template` (`always`) | `projectId` | Solo la base | Ninguno | `learn.microsoft.com/clarity/third-party-integrations/google-tag-manager` |
| LinkedIn (`linkedin`) | `linkedin/linkedin-gtm-community-template` (`always`) | `partnerId`; `linkedinConversionId` (`forEvents`) | `LinkedIn - <evento>` | Ninguno: conversión por conversion id o por reglas de URL | `linkedin.com/help/lms/answer/a1437736` |
| X/Twitter Ads (`x_ads`) | `twitter/google-tag-manager-base-tag` con `pixel_id` (`always`) | Pixel ID; ID de conversión para eventos | `X - <evento>` | Ninguno: la conversión se identifica por su ID | galería `owners/twitter/templates/google-tag-manager-base-tag` y `.../google-tag-manager-event-tag` |

**Nombre del evento en TikTok:** el campo `event` es un select con `macrosInSelect: true` sin texto libre. Un evento nativo va como valor del select y uno custom exige crear antes una constante (`gtm_create_variable`, type `'c'`) llamada `<Plataforma> - <Evento>` y referenciarla como `{{TikTok - <Evento>}}`. `gtm_create_tag`/`gtm_update_tag` validan las referencias `{{...}}` contra las variables del workspace, porque GTM mandaría el texto literal si la constante no existe.

#### Type del tag de una plataforma de galería (`cvt_<galleryTemplateId>`)

Una plataforma nativa tiene un type fijo (`gaawe`, `awct`, `flc`/`fls`, `baut`, `html`). El tag de una plantilla de galería lleva `cvt_<galleryTemplateId>`, un id que GTM genera en la primera sincronización y conserva aunque la plantilla se actualice. El modelo nunca lo escribe:

1. El catálogo marca esos tags con `tagType: 'gallery'` y declara `owner`/`repository` de la plantilla (la de un tercero, además, con `sha` fijo).
2. El chat manda `type: 'gallery'` y `platform: '<id>'` (más `tagRole: 'base' | 'event'` cuando la plataforma usa plantillas distintas para cada uno, como TikTok y X).
3. `resolveGalleryTagType` (`gtm/gallery-tag-type.ts`) verifica el consentimiento, detecta la plantilla en el workspace (por `galleryTemplateId` guardado o por `owner`+`repository`, nunca por nombre), la instala si falta y devuelve `cvt_<galleryTemplateId>`.
4. Un `cvt_...` que venga del modelo se valida contra las plantillas instaladas; si no corresponde a ninguna, `VALIDATION_ERROR`.

| Plantilla | `galleryReference` (owner / repository) | `galleryTemplateId` |
| --- | --- | --- |
| Meta Pixel | `facebook` / `GoogleTagManager-WebTemplate-For-FacebookPixel` | `5RM3Q` |
| TikTok Pixel (eventos) | `tiktok` / `gtm-template-pixel` | `MRQN8` |
| TikTok (base) | `luratic` / `TikTok` | `5TN5N` |
| Microsoft Clarity | `microsoft` / `clarity-gtm-template` | `MQDKZ` |
| LinkedIn InsightTag 2.0 | `linkedin` / `linkedin-gtm-community-template` | `TB7ZX` |
| X base | `twitter` / `google-tag-manager-base-tag` | `PBZB3` |
| X eventos | `twitter` / `google-tag-manager-event-tag` | `5D4TS` |

El nombre del evento se pone distinto en cada una (`PLATFORM_EVENT_NAME_MODE`, misma fuente para el prompt y el checklist): Meta tiene modos (nativo en `standardEventName`, custom en `customEventName`, o variable en `variableEventName`); TikTok es solo select más macro; GA4 y Bing usan un campo de texto; Floodlight, LinkedIn y X se identifican por ID; Clarity no tiene eventos.

#### Parámetros por plataforma (campos del tag de evento)

"Obligatorio" significa que el tag no queda completo sin el campo. Los datos que solo existen en la cuenta (label de conversión, activity tag, conversion id) se piden por `PLATFORM_INPUTS`. Lo que no se pudo confirmar queda marcado **sin confirmar**.

**GA4** (`gaawe`), fuente `developers.google.com/analytics/devguides/collection/ga4/reference/events`.

| Campo | ¿Obligatorio? | Qué es |
| --- | --- | --- |
| `eventName` | Sí | Nombre del evento en snake_case, por `{{DataLayer - event_name}}` o el recommended event elegido. |
| `measurementIdOverride` | Sí | Measurement ID `G-` de la propiedad. |
| `eventSettingsTable` | No | List de map `{parameter, parameterValue}` con los parámetros. Lo que se manda como `eventParameters` vuelve con este nombre. |
| `sendEcommerceData` | No | Con `true`, GA4 toma el ecommerce del dataLayer. |
| `currency`, `value`, `transaction_id`, `items` | Según evento | Dentro de `eventSettingsTable`; obligatorios en `purchase` (`currency` también en `refund` con `value`). |

**Google Ads** (`awct`), fuente `support.google.com/tagmanager/answer/6105160`.

| Campo | ¿Obligatorio? | Qué es |
| --- | --- | --- |
| `conversionId` | Sí | ID de conversión de la cuenta, numérico y sin `AW-`. |
| `conversionLabel` | Sí | Label de la acción de conversión. |
| `conversionValue` | No | Valor; vacío manda `0`. |
| `orderId` | No | Transaction ID para deduplicar. |
| `enableConversionLinker` | No | `true` por defecto; lee las cookies `_gcl_*`. |
| `conversionCookiePrefix` | No | Debe coincidir con el del Conversion Linker. |
| `rdp`, `enableNewCustomerReporting`, `enableProductReporting`, `enableShippingData` | No | Booleans, `false` en un tag de conversión. |
| Currency Code | No | Moneda ISO 4217. Clave del payload **sin confirmar**. |

**Floodlight** (`flc`/`fls`), fuente `support.google.com/tagmanager/answer/6107160` y `/6107168`.

| Campo | ¿Obligatorio? | Qué es |
| --- | --- | --- |
| `advertiserId` | Sí | El `src=` del snippet. |
| `groupTag` | Sí | El `type=`. |
| `activityTag` | Sí | El `cat=`. |
| `countingMethod` | No | Counter: standard, unique o per session. Sales: transactions o items sold. |
| `enableConversionLinker` | No | `true` por defecto. |
| `customVariable` | No | Variables `u1`, `u2`… como lista `{name, value}`. |
| `value`, `orderId`, `quantity` | Solo Sales | Revenue, Order ID y cantidad. Claves **sin confirmar**. |

**Meta** (`cvt_5RM3Q`), fuente `developers.facebook.com/docs/meta-pixel/reference`.

| Campo | ¿Obligatorio? | Qué es |
| --- | --- | --- |
| `pixelId` | Sí | Pixel ID. |
| `eventName` | Sí | Selector `standard` / `custom`. |
| `standardEventName` | Sí (estándar) | Evento estándar (enum de 17). |
| `customEventName` | No | Evento custom en PascalCase cuando `eventName = custom`. |
| `objectPropertyList` | No | List de `{name, value}` con los parámetros (`value`, `currency`, `contents`, `content_ids`…). |
| `eventId` | No | ID de deduplicación. |
| `advancedMatching` y `advancedMatchingList` | No | Boolean y list de `{name, value}` (`em`, `fn`, `ln`, `ph`…). |
| `useGA4Ecommerce`, `enhancedEcommerce`, `objectPropertiesFromVariable`, `consent`, `disablePushState`, `disableAutoConfig`, `dpoLDU`, `optInMetaCAPI` | No | Booleans de comportamiento y consentimiento; `optInMetaCAPI` siempre `false`. |

**TikTok** (plantilla `tiktok/gtm-template-pixel`), fuente `template.tpl` oficial.

| Campo | ¿Obligatorio? | Qué es |
| --- | --- | --- |
| `pixel_code` | Sí | Pixel ID. |
| `event` | Sí | Select más macro; `ValidEvents` valida los 21 nombres. |
| `event_id` | No | ID de deduplicación. |
| `hash` y datos de matching | No | Según el modo, `email`/`phone`/`external_id` o sus versiones `sha256_*`. |
| `enhance_ecomm` | No | `true` por defecto: usa el ecommerce de GA4 del dataLayer. |
| `single_multi_product`, `contents`, `content_id`, `content_type`, `content_name`, `content_category`, `price`, `quantity`, `value`, `currency`, `description`, `brand`, `query`, `status`, `order_id`, `customer_type` | No | Con `enhance_ecomm = false`. |
| `custom_properties` | No | Tabla key/value libre. |

**Bing/UET** (`baut`), fuente `learn.microsoft.com/advertising/msa-help/hlp_ba_proc_uet_tms_gtm`.

| Campo | ¿Obligatorio? | Qué es |
| --- | --- | --- |
| `uetqName` | Sí (tag) | Nombre de la cola global; por defecto `uetq`, no se le pide a la persona. |
| `eventType` | Sí | `PAGE_LOAD` (base) o `CUSTOM` (evento). |
| `customEventAction` | Sí (custom) | Event action en texto libre. |
| `eventValue` | No | Valor numérico. |
| `p_currency` | No | Moneda ISO 4217. |
| `tagId` | Solo base | UET Tag ID. |
| `c_*` | No | Flags de comportamiento y consentimiento. |

**Clarity** (`cvt_MQDKZ`): solo la base (`projectId`), sin tags de evento.

**LinkedIn** (`cvt_TB7ZX`), fuente `learn.microsoft.com/linkedin/marketing/conversions/conversions-api-gtm-guide`.

| Campo | ¿Obligatorio? | Qué es |
| --- | --- | --- |
| `partnerId` | Sí | Partner ID del Insight Tag. |
| `conversionId` | Sí | ID de la conversión; no hay campo de nombre. |
| `customUrl` | No | URL para conversiones event-specific. |
| `eventId` | No | ID de deduplicación. |

**Custom HTML** (`html`): el `html` es obligatorio y lo da la persona; el agente nunca inventa el snippet.

**Fuera de alcance:** CAPI (Conversions API de Meta, TikTok o equivalentes), sGTM, Consent Mode y deduplicación píxel y CAPI por `event_id`. Todo el flujo de destinos va por el píxel del navegador.

## 13. Identidad y cuentas

Detalle de seguridad en `SECURITY.md` §26. El backend local acepta solo el token Ed25519 que firma el proceso principal de Electron (`lib/desktop-token.ts`, vigencia máxima de 10 minutos) y lo asocia por correo a un usuario local con su organización (`lib/desktop-auth.ts`, `provisionLocalUser`). La interfaz elige la organización con la cabecera `x-gtm-agent-organization` y el backend verifica la membresía. Los permisos por propiedad (`viewer`, `editor`, `approver`, `admin` sobre `property_access`) se aplican en `lib/authorize.ts`.

### 13.1 Inicio de sesión: correo y contraseña

- Las cuentas viven en el Worker y la D1 de cada espacio. La contraseña se transforma con Argon2id en el proceso principal de Electron y nunca sale del equipo; cada espacio recibe una clave derivada propia y guarda solo `HMAC-SHA256(PASSWORD_PEPPER, clave)`. Error uniforme `401 invalid_credentials`.
- Solo Gmail o correos de empresa, con una regla única (`shared/account-rules/email-rules.js`) copiada a cada app con `npm run sync:account-rules`.
- El directorio (`apps/directory`) indica en qué espacios está un correo guardando solo un HMAC con `DIRECTORY_PEPPER`.
- Bloqueo por correo e IP, con un tope por correo desde cualquier IP (20 fallos, luego esperas que se duplican hasta 15 minutos como máximo).
- «Mantener la sesión iniciada», marcada por defecto (2.3).
- Restablecer la contraseña: enlace de un solo uso (24 horas, guardado como hash) que genera quien organiza; al usarlo se cierran todos los dispositivos de la persona y se le avisa dentro de la app.

### 13.4 Una persona en varios espacios

Una persona puede estar en varios espacios con la misma contraseña. Llevar una contraseña nueva a otro espacio (`PUT /v1/me/credential`) exige la clave actual de ese espacio o un inicio de sesión de ese dispositivo hace 10 minutos o menos. Cada dispositivo registra una clave protegida por Windows en cada espacio y firma cada solicitud, y cada espacio recibe una clave derivada solo para él.

### 13.6 Invitaciones e integrantes

Roles del espacio: Propietario e Integrante. Las invitaciones son aleatorias, de un solo uso, con vencimiento y revocación, y se guardan como hash; abrir el enlace no concede membresía. El Propietario puede restablecer la cuenta de una persona o volver a invitarla: queda un aviso (`account_notices`) que la persona ve al volver a entrar, y una invitación nueva cierra sus otros dispositivos. Solo el Propietario cambia «Puede publicar» (`members.can_publish`).

### 13.7 Conexión con Google

Cada persona conecta su propia cuenta de Google mediante Stape. En producción GTM y GA4 solo aceptan la cuenta del correo de la persona; cualquier otra solo en pruebas (`dev:desktop`, `stape/account.ts`). El acceso se guarda cifrado en el equipo (`stape/store.ts`) y nunca se registra. El modelo nunca recibe las herramientas, la conexión ni las credenciales de Stape. El camino `agent` no puede publicar; el camino `publish` solo se invoca después de verificar y consumir un registro de aprobación creado por un clic humano (`SECURITY.md` §25, `.claude/rules/security.md`).

## 14. Monitoreo GA4: capa integrada del producto

Muestra la salud operativa del tracking (qué se configuró en GTM frente a qué se observa en GA4), detecta caídas y degradación y alerta. Mismo backend, misma interfaz, mismos permisos y misma base; nunca un servicio aparte (`CLAUDE.md`). Analytics se lee con la conexión de Stape de la persona (`ga4/stape-client.ts`), y el ID de medición no se puede comparar con los flujos de datos de GA4 (2.3, «Stape: cobertura de GA4»).

### 14.1 Conexión y mapeo de propiedades GA4

Módulo `apps/backend/src/ga4/`: `client.ts` (elige el cliente de Stape en escritorio), `property-mapping.ts` y `routes.ts`. Tabla `ga4_property_mappings` (`DATABASE.md`), endpoints en `API.md`.

- **Vinculación 1:1:** `ga4_property_mappings.property_alias` es la PK. El `measurement_id` del contenedor (Google tag o configuración de GA4) se compara con el de la propiedad GA4 cuando es posible (`crossCheckMeasurementId`). Coincide: `state: 'active'`. No coincide, no se puede comprobar o falla la lectura: `state: 'warning'`, sin lanzar. `state: 'disconnected'` lo asigna solo el detector de 14.2.
- **Discovery, nunca a mano:** `ga4PropertyId`, `measurementId` y `timezone` salen del cliente de GA4. `revalidateGa4PropertyMapping` repite el cross-check («Probar conexión», `POST .../ga4/mapping/revalidate`).
- **ACL:** `viewer`+ lee y `editor`+ escribe (`authorize()`). `organization_id` está denormalizado para los trabajos sin sesión.
- **Errores propios** (`lib/errors.ts`): `GA4_API_ERROR`, `GA4_QUOTA_EXCEEDED`, `GA4_NOT_FOUND`, `GA4_PERMISSION_DENIED` (`wrapGa4Error`).

### 14.2 Recolección horaria y evaluador de salud

`ga4/time.ts` centraliza la aritmética de zona horaria (`@date-fns/tz`): `latestMatureDateHour` (hora actual truncada menos `MATURE_HOURS=4`), `hourlyRunDateRange` (ayer y hoy en la zona de la propiedad, porque GA4 filtra por día), `censusDateRange`/`backfillDateRange`, `dayOfWeekAndHourFromDateHour` y `dateHourNDaysBefore` (resta días conservando la hora).

`ga4/collector.ts` (con `collector-hourly.ts`, `collector-report.ts`, `collector-segmentation.ts` y `collector-event-set.ts`): un informe por propiedad por corrida (`dimensions: ['dateHour','eventName']`, `returnPropertyQuota: true`), con reintentos (`p-retry`) y concurrencia acotada entre propiedades (`p-limit`, `COLLECTOR_CONCURRENCY=3`). Upsert idempotente en `ga4_metrics_hourly` (PK `property_alias`, `hora_local`, `event_name`) con relleno de ceros para toda combinación de evento y hora madura que GA4 no devolvió. La primera corrida hace backfill de `BACKFILL_DAYS=14` días; las siguientes recolectan desde la última exitosa, hasta `MAX_GAP_BACKFILL_DAYS=30` días atrás.

- **Eventos a monitorear:** universo `published_events_catalog` (activos del alias) más `knowledge_events`. Se consultan los top `TOP_N_EVENTS=30` por volumen local de 7 días, los que todavía no tienen filas locales y los publicados en los últimos `RECENT_PUBLISH_WINDOW_DAYS=7`. El resto queda `sin_datos` con `outOfSetByCapacity: true`, nunca `caido`. Un census semanal (`runWeeklyCensusAndRevalidate`) consulta `eventName` y `eventCount` de 7 días y revalida el cross-check.
- **Cuota:** `ga4_property_mappings.last_property_quota` guarda la `PropertyQuota` del último informe; `hasQuotaBudget` la lee antes de correr y posterga la propiedad (`skippedByQuota`) si queda poco margen.
- **Informes opcionales**, solo con `hasExtendedQuotaBudget` y sin bloquear la corrida si fallan: métricas diarias (`fetchDailyMetrics`, `activeUsers`, `sessions`, `totalRevenue`, `conversions`, en `ga4_metrics_property_daily`) y segmentación por dispositivo y plataforma (`fetchEventSegmentation`, en `ga4_event_params_hourly`, con relleno de ceros).
- **Detector de desconexión:** `runGa4CollectionCycle` marca `state='disconnected'` solo con `STALE_FAILED_RUNS` corridas fallidas seguidas (`consecutive_failures`) y más de `STALE_HOURS=24` sin una recolección exitosa, así que tener la app cerrada no desconecta.

`ga4/evaluator.ts`: `recalculateBaselines` sobrescribe `ga4_metrics_baselines` (mediana y MAD por evento, día de la semana y hora de las últimas `BASELINE_WEEKS=3` semanas maduras, con `simple-statistics`). El corte superior de la ventana es estricto (`<`) para no contaminar la línea base con el dato evaluado, y el inferior se calcula desde la hora madura (`dateHourNDaysBefore`).

`evaluateEventHealth` (pura): sin línea base o con `n < BASELINE_WEEKS`, `sin_datos`; por debajo de `mediana − 1.5×MAD`, `degradado`; por debajo de `mediana − 3×MAD` (o conteo 0 con mediana positiva), `caido`; por encima de `mediana + 1.5×MAD`, `anomalousRise: true`. `MIN_MAD_FLOOR_RATIO` evita que un evento con MAD histórico 0 dispare `caido` ante cualquier variación.

**Programación:** el tick horario (`ga4/tick.ts`) lo programa la cola local (`jobs/local-scheduler.ts`).

### 14.3 Estado de salud y tablero

`ga4/views.ts` arma vistas sobre lo que calcula el evaluador, sin volver a consultar GA4. `severityForEventHealth` es la única fuente del mapeo: `caido` a `critical`, `degradado` a `attention`, `normal` con `anomalousRise` a `growth`, `normal` a `normal` y `sin_datos` a `null` (nunca cuenta como `normal`). `buildPropertyHealthView` arma por propiedad `linkState`, `collectorStale` y el KPI por evento: `count` (hora madura actual) frente a `previousCount` (mismo día de la semana y hora, 7 días antes) con `variationPct` (`null` si `previousCount` es 0). `buildGa4Overview` resume por severidad. `buildPropertyMetricsSummary` lee `ga4_metrics_property_daily` y `buildEventSegmentation` lee `ga4_event_params_hourly`.

Rutas: `GET .../ga4/health` (`viewer`+, `null` si no hay mapeo) y `GET /api/ga4/health` (todas las propiedades accesibles, `listGa4PropertyMappingsForAliases` sin N+1). Ver `API.md`.

**Interfaz, pantalla «Monitoreo»:** `app/monitoring/page.tsx`, `components/monitoring-panel.tsx` y `hooks/use-ga4-monitoring.ts` (TanStack Query con `refetchInterval`, más `useGa4PropertyMetrics` y `useGa4EventSegmentation`). Las gráficas son la copia del AreaChart v1.0.0 de Tremor Raw en `components/charts/area-chart.tsx` con sus helpers (`lib/get-y-axis-domain.ts`, `lib/has-only-one-value-for-key.ts`, `hooks/use-on-window-resize.ts`, `lib/chart-colors.ts` con tokens), sobre `recharts` v3, con `lucide-react` en lugar de `@remixicon/react` y utilidades retroportadas a Tailwind v3.4. `lib/**` está en el `content` de Tailwind para conservar las clases de `chart-colors.ts`. Es la única excepción al stack del skill `ui-component` y no se usa fuera de Monitoreo. `MetricsSummary` muestra 4 tarjetas (usuarios, sesiones, revenue, conversiones) de la propiedad activa.

### 14.4 Alertas operativas con cooldown

`ga4/alerts.ts` es el motor de alertas, sin sesión: lo llama el tick horario, nunca una request de usuario. Recibe los resultados de `evaluatePropertyHealth`.

- **Cooldown atómico:** la condición de cooldown vencido va dentro del `WHERE` del `onConflictDoUpdate` en `ga4_alert_history` (PK `rule_id`, `property_alias`, `event_name`), así dos ticks cercanos no mandan dos avisos iguales.
- **`ga4_alert_rules`** es opcional: sin fila se aplica el default en código (cooldown de 6 h, `minSeverity: 'attention'`, que cubre caído y degradado; `'growth'` solo con regla explícita). El id `default:<alias>` ancla el cooldown.
- **Destinatarios:** `resolveGa4AlertRecipients` toma `property_access` `viewer`+ sobre el alias más los owners y admins de la organización dueña del alias (`gtm_properties.organization_id`), filtrados por la preferencia `notifyGa4Alerts` (activa por defecto). La ACL se valida en `ga4/alerts.ts`, nunca en `notifications/service.ts`.
- **`sendGa4AlertEmail`** (`notifications/service.ts`) solo envía a destinatarios ya resueltos. La plantilla `ga4-alert-email.tsx` es siempre un mensaje breve con un enlace a Monitoreo, nunca tablas, KPIs ni tendencias.
- **Orden en el tick** (`ga4/tick.ts`): `detectAndSendGa4Alerts` corre después de `recalculateBaselines`, porque la evaluación necesita la línea base del mismo tick.
- **Interfaz:** `notifyGa4Alerts` es una casilla del panel de preferencias de notificación (`components/notification-preferences-panel.tsx`).

### 14.5 Chat de métricas (solo lectura)

`apps/frontend/components/monitoring-chat-widget.tsx` es un widget flotante dentro de Monitoreo, separado del chat general. En el backend, `MONITORING_SYSTEM_PROMPT` (`ai/chat-prompt.ts`), las tools de `ai/chat-monitoring-tools.ts` y el contexto `context: 'monitoring'` (`ai/chat.ts`, `ai/routes.ts`). El modelo es un analista del tablero: solo ve `monitoring_query` (datos de GA4 ya calculados) y `monitoring_insight` (visualizaciones), nunca las tools `gtm_*`. El resumen de salud que recibe sale de `buildGa4Overview`/`buildPropertyHealthView`.

## 15. Contexto acotado del chat

El contexto que viaja al modelo en cada turno está acotado:

- **Interfaz** (`apps/frontend/lib/chat-transport.ts`): `CHAT_HISTORY_WINDOW = 40` mensajes es lo máximo que `sendMessages` reenvía. `useChat` conserva el historial local completo; la ventana solo limita lo que viaja. Aplica también al chat de monitoreo.
- **Backend** (`ai/routes.ts`): `chatBodySchema.messages` es `.min(1).max(50)`. Un body con más mensajes da 400 y `runChatTurn` no se llama.
- **Persistencia del chat general** (`lib/chat-conversations.ts`, helpers en `lib/chat-storage.ts`): varias conversaciones en `localStorage` bajo `CHAT_CONVERSATIONS_KEY` (`'chat-conversations'`), cada una con nombre (derivado del primer mensaje, editable), su propio `handledPickIds` y un TTL de 30 días (`CHAT_RETENTION_TTL_MS`). Un borrador sin mensajes no aparece en Recientes hasta el primer turno (`saveActiveTurn`), y cada turno se guarda recortado a la ventana de 40. El store es un singleton fuera de React (`useSyncExternalStore`); `switchNonce` distingue un cambio de conversación de la persona de la creación automática del turno en curso. Eliminar una conversación limpia también su `handledPickIds`. En escritorio se sincroniza cifrada entre los equipos de la persona (2.2).
- **Chat de monitoreo:** una sola conversación bajo `MONITORING_CHAT_KEY`, fuera de Recientes.
- **Modo demo:** el store usa `DEMO_CHAT_CONVERSATIONS_KEY` (`conversationsStorageKey()`) con chats de ejemplo; el historial real no se lee ni se modifica mientras el modo demo está activo y vuelve al desactivarlo (`subscribeDemoMode`).

La ventana de 40 solo recorta el historial reenviado. Para más contexto se empieza una conversación nueva, que arranca con el estado real del workspace.

## 17. Historial y rollback

El Historial lista las versiones publicadas de cada propiedad (`publish_history`, ver `DATABASE.md`). Desde ahí una persona puede volver a una versión anterior (`apps/backend/src/rollback/routes.ts`).

```mermaid
sequenceDiagram
    participant P as Persona
    participant B as Backend local
    participant G as GTM
    P->>B: Confirma «Volver a esta versión»
    B->>B: Crea el registro de aprobación de este clic
    B->>G: gtm_rollback_to_version(versión, approvalRecordId)
    G-->>B: Versión publicada
    B->>B: Registra el historial y reconcilia el Catálogo
    B-->>P: Aviso de rollback por correo
```

### 17.1 Sin repetir el QA

`gtm_rollback_to_version` publica una versión que ya existe y que ya pasó por QA y aprobación cuando se publicó. No repite el ciclo de QA, pero exige la misma confirmación humana: el `approvalRecordId` se crea en el mismo request del clic y se verifica server-side antes de llamar a GTM, igual que en la publicación (`SECURITY.md`).

### 17.3 Catálogo después de un rollback

`reconcileAfterRollback` (`catalog/reconcile.ts`) hace tres pasos:

1. Lee las entidades activas en la versión restaurada.
2. Las compara con `agent_managed_entities`.
3. Las que están en la versión restaurada pasan a `active`. Las que estaban activas en otra versión y no están en la restaurada pasan a `rolled_back` y se muestran como «Revertido». Nunca se borran.

### 17.4 Aviso de rollback

El aviso por correo de un rollback no es configurable: `sendRollbackEmail` no consulta las preferencias de notificación y se envía siempre.
