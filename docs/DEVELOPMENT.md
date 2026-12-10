# DEVELOPMENT.md

Cómo correr el proyecto en local. Los scripts están en el `package.json` de la raíz, que delega en cada workspace npm.

## Requisitos previos

- Windows y Node.js 22 o superior (los scripts usan `--env-file`).
- Una cuenta de Google con acceso a un container de GTM de prueba (nunca desarrollar contra un container de producción).
- Una API key de al menos un proveedor de IA (Gemini tiene tier gratuito, ver `TECH_STACK.md`) o la suscripción de ChatGPT (`SECURITY.md` §27).
- Para crear un espacio: una cuenta de Cloudflare (el Worker y la D1 del espacio viven ahí).

## Arranque

```bash
npm install
npx playwright install --with-deps chromium
npm run dev:desktop
```

No hace falta ningún `.env`. `apps/desktop/scripts/dev.cjs`:

1. Usa la carpeta de datos `%LOCALAPPDATA%\GTM Tracking Agent`.
2. Aplica las migraciones de Drizzle sobre `data.sqlite`.
3. Levanta el backend en `127.0.0.1` con un puerto libre y la interfaz Next.js en `127.0.0.1:3011` (`GTM_AGENT_DESKTOP_FRONTEND_PORT` lo cambia).
4. Abre Electron cuando los dos responden.

Las variables que define y su significado están en `ENVIRONMENT.md`, «Escritorio». `CREDENTIALS_ENCRYPTION_KEY` se toma del entorno o de `apps/backend/.env` si existe; si no, se genera una vez y se guarda en `dev-credentials.key` dentro de la carpeta de datos. Si `apps/backend/.env` existe, el backend también lo carga, pero los valores que define `dev.cjs` mandan.

En la app: crea tu cuenta, crea un espacio o únete a uno, conecta GTM, GA4 y la IA en Ajustes (GTM y GA4 van por Stape) y pulsa «Sincronizar». Ver `ARCHITECTURE.md` 2.2 y 2.3.

Otros comandos:

```bash
npm run dev:cloudflare   # Worker del espacio en local (wrangler dev --local); antes construye el SDK en public/sdk/v1
npm run sdk:build        # construye el SDK de tracking (sdk/build.cjs)
npm run sdk:keygen       # genera una vez el par de claves Ed25519 que firma los lanzamientos del SDK
npm run sync:account-rules    # copia las reglas de correo de shared/account-rules/ a cada app que las usa
npm run check:account-rules   # comprueba que esas copias coinciden
```

## Base de datos

SQLite (`better-sqlite3`) con Drizzle. `dev:desktop` la migra al arrancar. A mano:

```bash
npm run db:generate    # genera migraciones desde el schema (drizzle-kit generate)
npm run db:migrate     # las aplica
npm run db:studio      # explorador visual de datos
```

Sin `DATABASE_URL`, la base vive en `<GTM_AGENT_DATA_DIR o apps/backend/data>/data.sqlite`. Las migraciones de la D1 de cada espacio están en `apps/cloudflare/migrations/` (ver su `README.md`).

## Probar el servidor MCP de forma aislada

```bash
npm run mcp:inspect      # MCP Inspector oficial contra el servidor local
```

## Conectar un modelo de IA

Recomendado: Gemini con una API key gratuita de Google AI Studio, para no generar costo mientras se itera. También se puede usar la suscripción de ChatGPT (`SECURITY.md` §27). Fuera de ese caso, una suscripción de chat (por ejemplo Claude Pro) no reemplaza una API key.

El chat llega al backend por `POST /api/users/:userId/chat` (`apps/backend/src/ai/routes.ts`). El modelo nunca puede publicar: `gtm_publish_version` y `gtm_rollback_to_version` quedan fuera de sus tools (`EXCLUDED_TOOL_NAMES`, `apps/backend/src/ai/chat.ts`).

## Flujo típico de una sesión

1. `npm run dev:desktop`.
2. Conectar el modelo de IA y GTM en Ajustes.
3. Agregar una propiedad de prueba (nunca producción).
4. Probar un cambio de punta a punta: pedirlo en el chat, validarlo en Pendientes, aprobarlo y publicarlo en Aprobación, y verificar que aparece en Historial y en Catálogo.

## Publicación y rollback

Publicar y revertir usan el camino `publish` de la conexión de Stape de la persona, siempre después de verificar y consumir un registro de aprobación creado por un clic humano (`SECURITY.md` §25). Los endpoints son `POST /api/properties/:alias/publish` y `POST /api/properties/:alias/rollback`; quien aprueba sale de la sesión, nunca del cliente.

## Autenticación HTTP

Con `GTM_AGENT_DESKTOP_AUTH=enabled`, las rutas protegidas de `/api/*` aceptan el token Ed25519 de corta duración que firma el proceso principal de Electron (`apps/backend/src/lib/desktop-token.ts` y `desktop-auth.ts`). Las excepciones públicas están en `apps/backend/src/server.ts`.

## Verificación local

```bash
npm test                 # backend
npm run test:ui          # frontend
npm run test:cloudflare  # Worker del espacio
npm run test:directory   # directorio de cuentas
npm run lint             # ESLint del backend
```

Detalle de las suites en `TESTING.md`. Los tipos se revisan con `npx tsc --noEmit` dentro de `apps/backend/` y `apps/frontend/`, y con `npm run check --workspace=apps/cloudflare` (o `apps/directory`).

> El código de la versión web heredada (Better Auth, Service Accounts, Inngest, Resend) sigue en el repo hasta su retiro (`ROADMAP.md`, «Paridad y retiro de la web»). No es un camino de desarrollo: cuando su comportamiento y el de escritorio difieren, manda escritorio.
