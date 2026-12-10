# PROJECT_STRUCTURE.md

Organización de carpetas y archivos del repositorio.

## 19. Estructura de repositorio

Workspace npm con cinco paquetes, cada uno con su propio `package.json`: `apps/backend` (Fastify + servidor MCP), `apps/frontend` (Next.js), `apps/desktop` (Electron), `apps/cloudflare` (Worker y D1 de cada espacio) y `apps/directory` (directorio de cuentas, Worker `gtm-agent-directory`). El `package.json` de la raíz declara los workspaces y delega los scripts (`npm run dev:desktop`, `npm test`, etc. funcionan desde la raíz). `sdk/` queda fuera del workspace: `npm run sdk:build` lo construye y lo sirve el Worker de cada espacio. La documentación de diseño está en `docs/`; `CLAUDE.md`, `AGENTS.md`, `README.md` y `ROADMAP.md` están en la raíz.

Árbol (carpetas y archivos de entrada; no lista cada archivo):

```
gtm-agent/
├── package.json                    # raíz del workspace, delega a cada app
├── ROADMAP.md                      # trabajo pendiente, por prioridad
├── CLAUDE.md / AGENTS.md / README.md / LICENSE
├── docs/                           # ARCHITECTURE.md, SECURITY.md, API.md, DATABASE.md, etc.
├── scripts/                        # sync-account-rules.cjs, sdk-sign.cjs, sdk-signing-keygen.cjs
├── shared/account-rules/           # reglas de correo; sync:account-rules las copia a cada app
├── .github/workflows/release-sdk.yml   # lanzamientos firmados del SDK
├── sdk/                            # SDK de tracking (window.tracker), servido por el Worker de cada espacio
│   └── tracking-sdk.js, tracker-qa.js, build.cjs, release.json, README.md
└── apps/
    ├── backend/
    │   ├── package.json, tsconfig.json, drizzle.config.ts, vitest.config.ts, eslint.config.js, .env.example
    │   ├── src/
    │   │   ├── server.ts                  # Fastify: rutas HTTP (nunca las ve el modelo)
    │   │   ├── mcp/
    │   │   │   ├── server.ts              # GTM_TOOL_NAMES/BROWSER_TOOL_NAMES y arranque por stdio
    │   │   │   ├── register-*.ts          # registro de tools por grupo (workspace, setup, versiones, navegador)
    │   │   │   ├── schemas.ts, safe-run.ts
    │   │   │   └── tools/                 # gtm.tools.ts (reexporta todas las gtm_*), gtm-write/-delete/-templates/-versions/-workspace-sync.tools.ts, gtm-tag-checks.ts, browser.tools.ts
    │   │   ├── gtm/
    │   │   │   ├── client.ts              # punto de entrada: credenciales, scopes, getGtmClient/getPublishGtmClient
    │   │   │   ├── gtm-client.ts, api/    # clase GtmClient y sus métodos por recurso (accounts, entities, versions, workspaces…)
    │   │   │   ├── property-registry.ts   # registro de propiedades (gtm_properties)
    │   │   │   ├── platform-catalog.ts, platform-catalog/  # catálogo de plataformas de destino
    │   │   │   ├── sdk-install-and-publish.ts, tracking-sdk-install.ts  # única excepción sin aprobación (ver CLAUDE.md)
    │   │   │   └── attribution.ts, mappers.ts, environments.ts, tag-context.ts, folder-sync.ts, …
    │   │   ├── browser/                   # runner.ts, sessions.ts, discovery.ts, qa-*.ts, paired-qa.ts, event-config-preview.ts, network-capture.ts, navigation-guard.ts, route-interceptor.ts, datalayer.ts
    │   │   ├── ai/                        # adapter.ts, mcp-client.ts, chat*.ts, guardrail*.ts, chatgpt*.ts, models-catalog.ts, process-report.ts
    │   │   ├── stape/                     # conexión con Stape: gateway.ts, policy.ts, retry.ts, scheduler.ts, store.ts, tagmanager-facade.ts, version-cache.ts, routes.ts…
    │   │   ├── ga4/                       # Monitoreo GA4: collector*.ts, evaluator.ts, alerts.ts, views.ts, stape-client.ts…
    │   │   ├── approval/, rollback/       # aprobación, publicación y rollback
    │   │   ├── qa/                        # run-qa-cycle.ts, failure-classifier.ts, enqueue.ts, qa-job.ts, routes.ts
    │   │   ├── jobs/                      # cola local (local-scheduler.ts, desktop-jobs.ts)
    │   │   ├── catalog/                   # reconcile.ts, query.ts, export.ts, validation/ (validación en vivo)
    │   │   ├── notifications/, access/, auth/, security/, tracking/, config/, lib/
    │   │   └── db/
    │   │       ├── schema.ts              # reexporta db/schema/*.ts
    │   │       └── schema/                # auth, organizations, properties, pending, publishing, knowledge, ga4, container-roles, catalog-validation
    │   ├── drizzle/                       # migraciones generadas
    │   └── tests/                         # un archivo por módulo, más helpers/ y fixtures/
    ├── frontend/                          # Next.js: app/ (rutas), components/, hooks/, lib/ (lib/demo/* = datos del modo demo)
    ├── desktop/                           # Electron: src/main.cjs, preload.cjs, app-paths.cjs, identity-*.cjs, chat-*.cjs, space-*.cjs, sdk-*.cjs; scripts/dev.cjs, scripts/provision-space.cjs; forge.config.cjs
    ├── cloudflare/                        # Worker del espacio: src/index.ts, src/routes/*, src/auth/*, src/release.json; migrations/; public/ (_headers versionado, sdk/v1/ generado al construir); wrangler.toml
    └── directory/                         # directorio de cuentas: indica en qué espacios está un correo sin guardarlo; src/index.ts, migrations/, wrangler.toml
```

Criterios de organización:

- Un módulo por responsabilidad. Cuando un archivo crece demasiado se divide y el original queda como punto de entrada que reexporta (`gtm/client.ts`, `mcp/server.ts`, `mcp/tools/gtm.tools.ts`, `db/schema.ts`, `gtm/platform-catalog.ts`), para no cambiar los imports ni los `vi.mock` de los tests (`CODING_STYLE.md`).
- Las utilidades transversales sin carpeta propia viven en `apps/backend/src/lib/` (`errors.ts`, `logger.ts`, `crypto.ts`, `authorize.ts`, `desktop-token.ts`, `desktop-auth.ts`, `rate-limit.ts`…).
- La lógica pura que conviene probar sin mocks se extrae a funciones exportadas (por ejemplo `matchEntitiesByName`, `classifyFailure`, `queryFilteredCatalog`).
- La integración concreta con un proveedor vive en un solo archivo (`notifications/resend-gateway.ts` detrás de la interfaz `EmailGateway`; `stape/gateway.ts` para toda llamada a Stape).
- `apps/frontend/` no comparte módulos con `apps/backend/`: habla con él por el proxy `app/api/backend/[...path]/route.ts` y `lib/api-client.ts`.
- `qa/inngest-*.ts`, `auth/` (Better Auth) y `notifications/resend-gateway.ts` pertenecen al código web heredado, que se retira según `ROADMAP.md` («Paridad y retiro de la web»).
