# Migraciones D1

Cada instalación Worker/D1 representa un espacio. Las migraciones se aplican a la base recién creada por el organizador.

`0001_space_schema.sql` crea:

- `space`: una única fila con el nombre del espacio.
- `members`: integrantes con rol `owner` o `member`, la capacidad «Puede publicar» (`can_publish`) y estado activo o revocado. Solo puede haber un `owner`, y siempre puede publicar.
- `devices`: cada dispositivo se identifica por la huella de su clave pública P-256 y firma cada solicitud. El Worker no recibe la contraseña ni tokens de servicios de identidad externos.
- `invitations`: invitaciones de un solo uso, guardadas como hash, con vencimiento y revocación.
- `proof_replays`: pruebas de firma ya usadas, para rechazar repeticiones.
- `shared_documents`: datos compartidos del espacio (`settings`, `pending-items`, `event-contracts`, `alerts`, `catalog`) con control optimista de versiones.
- `sync_changes` y `sync_operations`: cursor creciente de cambios para «Actualizar del equipo» y deduplicación de reintentos de «Compartir cambios». No purgar `sync_operations` sin definir un plazo compatible con la recuperación de clientes y los reintentos.
- `approvals`: constancia del clic de una persona para publicar una versión concreta (container, versión y `fingerprint`), con vencimiento y consumo único.
- `audit_events`: auditoría de las acciones del espacio.

`0002_accounts.sql` agrega las cuentas con correo y contraseña:

- `member_credentials`: por integrante, `HMAC-SHA256(PASSWORD_PEPPER, clave)` de la clave que el escritorio deriva de la contraseña (el servicio nunca recibe la contraseña), con el contador de fallos y el bloqueo.
- `password_resets`: enlaces de un solo uso para restablecer la contraseña, generados por quien organiza, guardados como hash y válidos 24 horas.
- `login_attempts`: intentos de inicio de sesión por IP y minuto.

`0003_private_chats.sql` agrega el historial de chat privado de cada integrante, cifrado de punta a punta en el escritorio:

- `member_keys`: la clave de datos del historial, envuelta con una clave derivada de la contraseña. Una por integrante.
- `private_chats`: una fila por conversación con el texto cifrado (máximo 512 KiB), la marca del equipo que decide qué versión gana (`updated_at`), la marca de eliminación (`deleted`) y el cursor creciente del servicio (`synced_at`).

Las rutas `/v1/me/chat-key` y `/v1/me/chats` usan siempre el integrante del dispositivo que firma: nadie más del espacio, tampoco quien organiza, puede leer esas filas. Retirar a una persona borra sus filas de ambas tablas.

`0004_login_throttle_and_notices.sql`:

- `login_ip_failures`: fallos seguidos de un correo desde una IP. Desde el 5.º, esa IP espera 30 s que se duplican hasta 64 min. Guarda `HMAC("login-email:" + correo)` y `HMAC("login-ip:" + IP)`, nunca el correo ni la IP.
- `login_failures` es el tope por correo desde cualquier IP: desde el fallo 20, 60 s que se duplican hasta 15 min como máximo. La migración recorta a 15 min cualquier bloqueo más largo.
- `login_attempts.ip` guarda `HMAC("login-ip:" + IP)`, nunca la IP en claro; la migración borra los contadores que no tienen esa forma.
- `account_notices`: avisos para la persona cuando su contraseña de este espacio cambió con un enlace de quien organiza (`password_reset`) o con una invitación nueva (`reinvited`), con quién, cuándo y qué dispositivo lo hizo. Se conservan 90 días y se borran si la persona sale del espacio.

`0005_device_recent_auth.sql` agrega `devices.authenticated_at`: cuándo demostró el dispositivo la contraseña del espacio por última vez. `PUT /v1/me/credential` sin la clave actual solo se admite si fue hace 10 minutos o menos.

`0006_space_location.sql` agrega `space_location` (una fila): el id de la cuenta de Cloudflare, el nombre del Worker y el nombre e id de la base D1 del espacio. Ningún dato es secreto ni alcanza para publicar sin una sesión de Wrangler en esa cuenta. Lo escribe y lo lee solo quien organiza (`GET`/`PUT /v1/space/location`); el escritorio lo guarda al crear el espacio y después de cada actualización, y lo usa para actualizar desde otro computador.

`0007_space_meta.sql` agrega la marca del espacio en `relay_space_meta`, que `0009` reemplaza por `gtm_agent_space_meta`: una sola fila (`id = 1`) con la marca de GTM Tracking Agent, el identificador aleatorio del espacio, el hash del correo de quien organiza (nunca el correo), el nombre, las versiones, el estado y el último paso de creación. La escribe la creación desde el escritorio y el Worker solo la lee (`GET /gtm-agent-space`, sin secretos).

`0008_sdk_install.sql` agrega `relay_sdk_install`, que `0009` reemplaza por `gtm_agent_sdk_install` (una fila, `id = 1`): la versión del SDK de tracking que sirve el Worker del espacio (`version`, `source` `bundled` o `release`, `manifest_sha256`, `installed_at`). La escribe el escritorio de quien organiza solo después de comprobar que el Worker sirve ese manifiesto y el Worker la informa en `GET /v1/version` (campo `sdk`). Los archivos del SDK no están en D1: son archivos estáticos del Worker (`public/sdk/v1/`, `[assets]` en `wrangler.toml`).

`0009_rename_tables.sql` crea `gtm_agent_space_meta` y `gtm_agent_sdk_install` con el nombre actual del producto y copia en ellas las filas de `relay_space_meta` y `relay_sdk_install` (la marca pasa a `gtm-agent-space`). Es solo aditiva: las tablas `relay_*` quedan sin uso y se borran con el Worker 8, cuando ninguna app de la ventana de compatibilidad las lea (`ROADMAP.md`).

`0010_qa_links.sql` agrega los enlaces de QA en escritorio (`docs/SECURITY.md` §30):

- `gtm_agent_qa_keys`: clave pública Ed25519 de firma de QA de cada equipo (`key_id`, `member_id`, `device_id`, `public_key`, `created_at`), registrada con `PUT /v1/qa/keys`; hasta 10 por persona. Solo verifica mientras la persona sigue activa y el dispositivo no se retiró.
- `gtm_agent_qa_picks`: selección visual que envió el panel del SDK (`POST /qa/picks/:id`), solo el primer envío, hasta que el backend local la lee (`GET /qa/picks/:id`). Resultado de 64 KB y captura de 1,9 MB como máximo; las vencidas se borran al escribir.

Después de aplicar migraciones hay que desplegar el Worker de la misma versión. El Worker anterior sigue funcionando con el esquema nuevo mientras tanto.

Las rutas de cuentas exigen el secreto `PASSWORD_PEPPER` (lo crea la provisión del espacio con `wrangler secret put PASSWORD_PEPPER`); sin él responden `503 auth_not_configured`.

El espacio no guarda conexiones ni credenciales de Google: GTM y GA4 se conectan por persona mediante Stape, desde el backend local (ver `docs/SECURITY.md` §25).

## Reglas para migraciones nuevas

- Numeración continua (`0004_…`, `0005_…`) y, en el mismo cambio, subir `schemaVersion` y `workerVersion` en `src/release.json` (una prueba lo comprueba).
- Solo cambios aditivos: el Worker de la versión anterior tiene que seguir funcionando con el esquema nuevo, porque la actualización aplica las migraciones antes de publicar el código. Borrar o renombrar se hace en una versión posterior, cuando ningún Worker admitido usa lo que se quita.
- Nada destructivo: una prueba (`src/migrations-guard.test.ts`) falla si una migración contiene `DROP TABLE/COLUMN/INDEX/VIEW/TRIGGER`, `RENAME`, `ALTER TABLE ... DROP`, `DELETE FROM`, `TRUNCATE` o `PRAGMA writable_schema`. Una excepción justificada se declara en `src/migrations-allowlist.json` con el nombre del archivo, el motivo (obligatorio) y los fragmentos exactos de SQL permitidos; una excepción que ya no coincide con nada también falla, para no dejar permisos viejos.
- Un binding o un secreto nuevo se declara en el manifiesto de `src/release.json` (clave `manifest`) en el mismo cambio: la prueba `release-manifest.test.ts` lo compara con `wrangler.toml` y con `env.ts`. El actualizador crea lo que falte, genera cada secreto nuevo una sola vez y nunca lee ni reemplaza los existentes.
- La prueba `schema-compat.test.ts` comprueba que el Worker actual atiende lo que llama la aplicación sobre el esquema de la versión anterior.
- Una migración ya publicada no se edita: Wrangler la registra por nombre en `d1_migrations` y no la vuelve a correr.

La tabla `gtm_agent_update_lock` no es una migración: la crea el actualizador del escritorio (`apps/desktop/src/space-update.cjs`) para que dos computadores no actualicen el mismo espacio a la vez. El Worker no la usa.

Aplicación local: `npx wrangler d1 migrations apply relay-space --local` (`relay-space` es el `database_name` local de `apps/cloudflare/wrangler.toml`, uno de los identificadores del nombre anterior; cada espacio real usa la D1 que crea la provisión).

Aplicación remota: durante el setup autorizado por el organizador contra la base que acaba de crear, y después solo desde «Actualizar» en el escritorio de quien organiza (ver `docs/ARCHITECTURE.md` 2.2). El endpoint de alta (`POST /v1/bootstrap`) exige un secreto aleatorio de al menos 32 caracteres configurado con `wrangler secret put SETUP_SECRET`; ese secreto se usa una sola vez y no sustituye la firma del dispositivo del organizador.
