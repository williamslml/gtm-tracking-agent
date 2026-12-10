# ENVIRONMENT.md

Variables de entorno del proyecto. Las variables propias del producto llevan el prefijo `GTM_AGENT_` (excepción de nombres en `CONVENTIONS.md`).

**`npm run dev:desktop` no necesita ningún `.env`**: `apps/desktop/scripts/dev.cjs` define todo lo necesario (ver «Escritorio»). Las demás variables son opcionales y sirven para cambiar un valor por defecto. Si existen, se leen de `apps/backend/.env` y `apps/frontend/.env.local` (ignorados por git); las plantillas son `apps/backend/.env.example` y `apps/frontend/.env.example`. Ninguna credencial va en el repositorio.

> El código web heredado lee además variables propias (Service Accounts y OAuth de Google, Better Auth, `TRUSTED_PROXY_CIDRS`, Resend e Inngest) que escritorio no usa. Se retiran junto con ese código (`ROADMAP.md`, «Paridad y retiro de la web»).

## Escritorio (`apps/desktop/`, `npm run dev:desktop`)

`apps/desktop/scripts/dev.cjs` arma el entorno del backend y de la interfaz. Al backend le pasa `GTM_AGENT_DATA_DIR`, `DATABASE_URL` (`<datos>\data.sqlite`), `HOST=127.0.0.1`, un `PORT` libre, `APP_BASE_URL` (la URL de la interfaz), `GTM_AGENT_DESKTOP_AUTH`, `GTM_AGENT_GOOGLE_ANY_ACCOUNT`, `CHAT_MAX_STEPS=16`, `APP_NAME` y `CREDENTIALS_ENCRYPTION_KEY` (del entorno, de `apps/backend/.env` o, si no hay, generada una vez en `<datos>\dev-credentials.key`). A la interfaz le pasa `BACKEND_URL`, `NEXT_PUBLIC_APP_NAME` y `PORT`. A Electron le pasa `GTM_AGENT_DATA_DIR`, `GTM_AGENT_DESKTOP_URL`, `GTM_AGENT_REPO_ROOT` y, si está definida, `GTM_AGENT_DIRECTORY_URL`.

```
GTM_AGENT_DESKTOP_AUTH=enabled         # el backend acepta el token local Ed25519 que firma Electron (clave pública en GTM_AGENT_DATA_DIR/identity/session-public.jwk), escucha solo en 127.0.0.1 y rechaza orígenes ajenos
GTM_AGENT_GOOGLE_ANY_ACCOUNT=enabled   # solo pruebas: GTM y GA4 aceptan cualquier cuenta de Google; sin efecto con NODE_ENV=production; el instalador no la define
GTM_AGENT_DATA_DIR=                    # por defecto %LOCALAPPDATA%\GTM Tracking Agent: base SQLite, acceso de Stape, credencial de ChatGPT e identidad local (identity/)
GTM_AGENT_DESKTOP_FRONTEND_PORT=3011   # puerto preferido de la interfaz; el del backend se elige libre
GTM_AGENT_DESKTOP_URL=                 # dirección de la interfaz que abre Electron (la define dev.cjs)
GTM_AGENT_REPO_ROOT=                   # raíz del repo, para provisionar el Worker del espacio (la define dev.cjs)
GTM_AGENT_NODE_PATH=                   # ejecutable de Node para el servidor MCP empaquetado (por defecto `node`)
GTM_AGENT_DIRECTORY_URL=               # opcional: directorio de cuentas (por defecto https://gtm-agent-directory.gtm-agent-cloudflare.workers.dev); dev.cjs también la lee de apps/frontend/.env.local
STAPE_GTM_URL=                         # opcional, solo https: servidor MCP de Stape para GTM
STAPE_GA4_URL=                         # opcional, solo https: servidor MCP de Stape para GA4
GTM_AGENT_STAPE_CONCURRENCY=4          # opcional: llamadas simultáneas a Stape, entero de 1 a 8 (otro valor usa 4); un error de cuota la baja a 1 un rato
```

La espera y el reintento ante cuota en las llamadas por Stape no tienen variables propias: los topes están fijos en `stape/retry.ts` (ver `ERROR_HANDLING.md`).

## Base de datos

```
DATABASE_URL=              # ruta del archivo SQLite; vacía usa <GTM_AGENT_DATA_DIR o apps/backend/data>/data.sqlite
```

`apps/backend/src/db/client.ts` usa `better-sqlite3` y trata `DATABASE_URL` siempre como ruta de archivo, nunca como cadena de conexión. `drizzle.config.ts` está fijo al dialecto SQLite. Los datos compartidos de cada espacio viven en su D1 (`docs/ARCHITECTURE.md` 2.2).

## Cifrado de credenciales locales

```
CREDENTIALS_ENCRYPTION_KEY=      # 32 bytes en base64, clave de AES-256-GCM (crypto nativo de Node)
```

Generarla con `openssl rand -base64 32`. Es la clave maestra con la que el backend cifra las API keys de IA de cada persona (tabla `user_model_config`, `DATABASE.md`); las API keys en sí se cargan desde Ajustes, nunca en una variable.

## Navegador de QA

```
PLAYWRIGHT_HEADLESS=true
QA_TARGET_TIMEOUT_MS=5000        # espera de eventos en el dataLayer, ver ARCHITECTURE.md 7.4
QA_NETWORK_MATCH_TIMEOUT_MS=     # opcional, por defecto 10000: espera de la llamada de red de una plataforma
QA_NAV_DELAY_MS=                 # opcional, por defecto 1500: pausa antes de la navegación inicial; 0 la apaga
QA_TRACKING_GRACE_MS=            # opcional, por defecto 1500: margen para que lleguen los envíos tras la interacción; 0 lo apaga
QA_JS_HOOKS=                     # opcional: `false` apaga los ganchos de JS de las plataformas (diagnóstico)
CATALOG_VALIDATION_DELAY_MS=     # opcional, por defecto 3000: pausa entre validaciones en vivo del Catálogo
```

## SDK de tracking por espacio (`window.tracker`, ver ARCHITECTURE.md 7.7 y sdk/README.md)

No hay un SDK central: cada espacio lo sirve desde su propio Worker, en la cuenta de Cloudflare de su Propietario. No hace falta ninguna variable de Cloudflare.

```
TRACKING_SDK_URL=                  # solo desarrollo y pruebas (se ignora con NODE_ENV=production): reemplaza la URL del SDK de todas las propiedades
GTM_AGENT_SDK_API_ORIGIN=          # solo al construir el SDK (`npm run sdk:build`): origen https del backend para los overlays de QA; vacía, fallan cerrados
GTM_AGENT_SDK_RELEASES_URL=        # lista de lanzamientos del SDK para «Actualizar SDK» (forma de la API de GitHub Releases, https); por defecto la del repositorio
```

- `TRACKING_SDK_URL` la lee el backend (`apps/backend/src/config/app.ts`) y la usa `gtm/sdk-origin.ts` antes que el espacio de la propiedad. En producción la URL sale siempre de `gtm_properties.sdk_origin`; sin espacio asociado, `gtm_ensure_tracking_sdk_installed` devuelve `{ installed: false, reason: 'sdk-not-configured' }` sin tocar GTM.
- `GTM_AGENT_SDK_RELEASES_URL` la lee el proceso principal de Electron. Los lanzamientos se leen sin credenciales: la app nunca lleva un token de GitHub.
- El SDK que trae la app (`sdk/`) se construye al crear o actualizar un espacio, así que el equipo necesita las dependencias del repositorio (esbuild).

## QA manual y selección visual

Estas dos variables son solo de la web. En escritorio (`GTM_AGENT_DESKTOP_AUTH=enabled`) no se usan: el backend firma los enlaces con la clave Ed25519 del equipo (`GTM_AGENT_DATA_DIR/qa-signing-key.pem`, se crea sola) y el Worker del espacio de la propiedad verifica y recibe la selección (`SECURITY.md` §30). Lo único que necesita es que la propiedad esté asociada al SDK de un espacio.

```
QA_LINK_SECRET=                          # HMAC-SHA256 de los enlaces `?tracker_qa=` y `?tracker_pick=`; generarla con `openssl rand -base64 32`
APP_PUBLIC_URL=https://app.ejemplo.com   # origen absoluto al que el panel de selección visual envía el elemento elegido
```

Los dos enlaces los abre una persona contra el sitio real de un cliente, y el módulo del SDK registra el `eventConfig` (QA) o el `draftEventConfig` (selección) que trae el payload. Sin firma, cualquiera que arme ese base64 a mano podría inyectar eventos arbitrarios en el dataLayer de un sitio ajeno. `browser/qa-links.ts` firma el payload con `QA_LINK_SECRET` y `tracker-qa.js` manda payload y firma a `POST /api/qa-links/verify` **antes de registrar nada**. La verificación vive en el servidor porque el SDK es JavaScript público y cualquier clave embebida ahí sería legible. Sin `QA_LINK_SECRET`, crear un enlace de QA en la web falla con `CONFIG_ERROR`.

`APP_PUBLIC_URL` es la única URL del proyecto que debe ser alcanzable desde cualquier origen: `createElementPick` (`apps/backend/src/browser/element-picks.ts`) arma con ella `${APP_PUBLIC_URL}/api/element-picks/:id` (ruta del frontend `apps/frontend/app/api/element-picks/[id]/route.ts`) y la embebe en el enlace. Sin definir, `createElementPick` lanza `CONFIG_ERROR` en la web; nunca se inventa una URL.

## General

```
NODE_ENV=development|production
PORT=3000
HOST=127.0.0.1               # interfaz de escucha del backend; con GTM_AGENT_DESKTOP_AUTH=enabled siempre es 127.0.0.1
LOG_LEVEL=info
APP_NAME=GTM Tracking Agent  # opcional, ver CONVENTIONS.md
APP_BASE_URL=                # origen de la interfaz, para armar enlaces absolutos (en escritorio la define dev.cjs)
CHAT_MAX_STEPS=              # opcional, por defecto 8 (tope 20): acciones por turno del chat; dev:desktop usa 16
```

## Frontend (`apps/frontend/`)

```
BACKEND_URL=http://localhost:3000   # solo servidor; coincide con el PORT del backend (en escritorio la define dev.cjs)
NEXT_PUBLIC_APP_NAME=               # equivalente a APP_NAME para el navegador (en escritorio la define dev.cjs)
NEXT_PUBLIC_DEMO_MODE_EMAIL=        # opcional: único correo que ve el modo demo en el menú de usuario; vacía lo oculta para todos
GTM_AGENT_DIRECTORY_URL=            # opcional: directorio de cuentas; lo lee dev.cjs y se lo pasa a Electron
```

## Secretos de los Worker

- Worker de cada espacio (`apps/cloudflare/`): `SETUP_SECRET` y `PASSWORD_PEPPER`. Los crea la provisión del espacio con `wrangler secret put`; sin `PASSWORD_PEPPER` las rutas de cuentas responden `503 auth_not_configured`. Ver `apps/cloudflare/migrations/README.md`.
- Directorio de cuentas (`apps/directory/`): `DIRECTORY_PEPPER`. Ver `apps/directory/README.md`.
