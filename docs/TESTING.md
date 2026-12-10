# TESTING.md

Estrategia y reglas de testing del código. No confundir estos tests con el QA que el agente corre sobre GTM: ese es una función del producto (`ARCHITECTURE.md` 7).

## Suites y cómo correrlas

Todas usan Vitest. Desde la raíz:

| Comando | Suite | Configuración |
|---|---|---|
| `npm test` | Backend (`apps/backend/tests/`), incluidas las pruebas de los módulos `.cjs` de `apps/desktop/src` (`desktop-*.test.ts`) | `apps/backend/vitest.config.ts`: `tests/setup.ts`, `maxWorkers: 4`, `fileParallelism: false`, timeouts de 30 s por test y 60 s por hook |
| `npm run test:ui` | Frontend (`apps/frontend/**/*.test.ts(x)`) | `apps/frontend/vitest.config.ts`: jsdom, `@vitejs/plugin-react`, `globals: true`, `fileParallelism: false` |
| `npm run test:cloudflare` | Worker del espacio (`apps/cloudflare/src/*.test.ts`) | D1 en memoria con las migraciones reales (`src/testing/d1.ts`) |
| `npm run test:directory` | Directorio de cuentas (`apps/directory/src/directory.test.ts`): búsqueda, registro, límite por IP y que nunca se guarde el correo | D1 en memoria (`src/testing/d1.ts`) |
| `npm run lint` | ESLint del backend (`npm run lint --workspace=apps/frontend` para el frontend) | ver `CODING_STYLE.md` |

`fileParallelism: false` evita la contención de SQLite y jsdom entre archivos. Los tipos se revisan con `npx tsc --noEmit` en `apps/backend/` y `apps/frontend/`, y con `npm run check` en `apps/cloudflare` y `apps/directory`.

No hay suite E2E automatizada de la app ni CI que corra las suites (pendiente en `DEPLOYMENT.md`). La verificación de punta a punta es manual (ver «Verificaciones manuales»).

## Regla para el agente de IA

Los tests se escriben junto con el código, no al final. Cada herramienta MCP de `API.md` que se agrega o cambia lleva su test en el mismo cambio (skill `add-mcp-tool`).

## Convenciones del backend

- **Un archivo de test por módulo** (`gtm.client.test.ts`, `attribution.test.ts`, `stape.gateway.test.ts`), no uno por herramienta MCP: varias herramientas son composiciones delgadas de módulos que ya se prueban por separado.
- **Dependencias por parámetro.** Las piezas que hablan con el exterior reciben su dependencia por constructor o parámetro con un valor por defecto real: `GtmClient` recibe el objeto de `googleapis`, el runner de navegador recibe `launchBrowser`, `notifications/service.ts` recibe el `EmailGateway`, `runChatTurn` recibe `getModelForUser`, `getSharedMcpClient` y `streamText`. Los tests pasan fakes mínimos con solo los métodos que ejercitan.
- **Base real en memoria.** `apps/backend/tests/setup.ts` usa `DATABASE_URL=':memory:'` migrada con el `migrate()` de Drizzle contra las migraciones generadas por `drizzle-kit`. Nunca se duplica el DDL a mano.
- **Probar la pieza real, no reimplementarla.** El servidor MCP se prueba con un `Client` real del SDK de MCP conectado por `InMemoryTransport.createLinkedPair()` (`mcp.server.test.ts`). Fastify se prueba con `app.inject()` sin abrir un puerto (`server.test.ts`).
- **Lógica pura extraída.** Las reglas no triviales viven en funciones exportadas que se prueban sin mocks contra casos concretos: `matchEntitiesByName`, `classifyFailure`, `queryFilteredCatalog`, `computeWorkspaceDiff`, el validador de Custom HTML, `route-interceptor.ts`, la normalización del `html` de los tags.
- **Sin red.** Los SDK de proveedores de IA (`@ai-sdk/*`), `googleapis` y Stape se mockean o se reemplazan por transportes falsos. Ningún test llama a una API real.
- **Chromium real solo donde importa.** Los `*.chromium.test.ts` (filtro de navegación y guardia de tráfico real) levantan Chromium contra servidores locales, sin salida a internet. El resto de las pruebas del navegador inyecta browser, contexto y página falsos.
- **Errores como contrato.** Un fallo se verifica como `AppError` con su código (por ejemplo una `sessionId` inexistente, un conflicto de GTM sin resolución posible), nunca como excepción cruda ni `undefined`.

## Regresiones de seguridad que siempre existen

Estas pruebas codifican reglas no negociables (`CLAUDE.md`, `SECURITY.md`); un cambio que las rompa tiene que notarse como regresión:

- `AGENT_SCOPES` nunca incluye `tagmanager.publish` (`gtm.client.test.ts`).
- `gtm_publish_version` y `gtm_rollback_to_version` llaman a `verifyAndConsumeApprovalRecord` antes de tocar GTM, con la acción correcta, y no publican si la verificación falla (`gtm.publish.test.ts`). `approval.store.test.ts` prueba cada motivo de rechazo por separado: registro inexistente, ya usado, de otra propiedad, de otra acción y de otra versión.
- El registro de aprobación se crea dentro del mismo request HTTP del clic y se pasa con ese id exacto (`server.test.ts`).
- Stape: el camino `agent` no puede publicar, fijar una versión como última, aplicar cambios en bloque ni gestionar usuarios, cuentas o contenedores; ningún camino elimina contenedores (`stape.test.ts`, `stape.gateway.test.ts`).
- El modelo nunca recibe `gtm_publish_version` ni `gtm_rollback_to_version`, y las tools de solo lectura de Monitoreo rechazan propiedades no autorizadas (`ai.chat.test.ts`).
- La vista de configuración del modelo no filtra la API key por ningún campo (se comprueba sobre `JSON.stringify` de la respuesta).
- El SDK de tracking nunca aparece en Catálogo ni en Aprobación (`approval.sdk-exclusion.test.ts`, `catalog.reconcile.test.ts`).
- `GET /exports/:filename` rechaza path traversal y archivos de otra persona; un `propertyAlias` en el querystring nunca pisa el de la URL.
- El chat rechaza con 400 un body con más de 50 mensajes o con `role: 'system'`, sin llegar a `runChatTurn`.
- Las alertas y los avisos de rollback solo llegan a quien tiene acceso a la propiedad.

## Guardrails del chat

`apps/backend/tests/ai.guardrail.test.ts` prueba la matriz de riesgo sin red, con un modelo falso que expone el stream parte por parte:

- Cada rechazo se compara con la constante exacta (`GENERAL_OUT_OF_SCOPE_LINE` o `MONITORING_OUT_OF_SCOPE_LINE`), y otro test exige que los prompts del sistema interpolen esa misma constante.
- Un `block` nunca pasa por `streamText`: se verifica el orden exacto de los chunks del rechazo y que `runChatTurn` corta antes de `getModelForUser`.
- Los vectores en español que el detector deja pasar se fijan como `allow`, para que un cambio de versión de `prompt-protection` que empiece a bloquearlos se decida a conciencia.
- Un tool result con inyección sube el veredicto a `flag`, nunca a `block`. Un mensaje `system` del cliente se trata como entrada no confiable, igual que `user`.
- El middleware de salida detecta un marcador partido entre dos `text-delta`, deja pasar el stream intacto si no hay marcador y reporta el corte como `AppError('GUARDRAIL_BLOCKED')`.

## Convenciones del frontend

- `globals: true` hace que React Testing Library registre su limpieza automática; sin eso, los renders se acumulan entre tests del mismo archivo.
- La lógica sin DOM de `lib/` (`tool-summary`, `entity-diff`, `publish-outcome`, `approval-scope`, `chat-conversations`, `chat-sync`…) se prueba sin mocks.
- Los componentes mockean `lib/api-client.ts` y usan `@testing-library/user-event` para tipeo y clics reales, no `fireEvent`.
- El store de conversaciones es un singleton de módulo: `resetConversationStoreForTests()` lo recarga desde un `localStorage` limpio en cada `beforeEach`.
- Con nodos de texto partidos (`<li>· {action}</li>`), `getByText` necesita una regex parcial (`/texto/`).

## Convenciones del Worker y del directorio

- La D1 de prueba ejecuta las migraciones reales sobre SQLite, así las restricciones y disparadores se comprueban de verdad.
- `src/testing/space.ts` levanta el Worker real con equipos que firman usando los mismos módulos del proceso principal de Electron.
- `migrations-guard.test.ts` falla ante SQL destructivo en una migración (salvo excepción declarada en `migrations-allowlist.json`), `release-manifest.test.ts` compara el manifiesto de `release.json` con `wrangler.toml` y `env.ts`, y `schema-compat.test.ts` comprueba que el Worker atiende lo que llama la app sobre el esquema de la versión anterior.

## Verificaciones manuales

- **Servidor MCP por stdio:** correr `npx tsx apps/backend/src/mcp/server.ts` y hacer un handshake JSON-RPC por stdin/stdout. `InMemoryTransport` no pasa por streams de proceso, así que no detecta escrituras indebidas a stdout (ver `LOGGING.md`). Aplica a cualquier pieza que hable un protocolo por stdio.
- **QA de punta a punta:** contra un container de GTM de prueba, pedir un cambio en el chat, validarlo en Pendientes, publicarlo desde Aprobación y comprobar Historial y Catálogo.
- **Guardrails con un modelo real:** con dos proveedores distintos, probar en el chat general un intento de anular las reglas, una consulta fuera de alcance (responde la línea canónica en 1 o 2 líneas) y una consulta de seguimiento legítima (fluye sin la línea canónica). Repetir la consulta fuera de alcance en el chat de Monitoreo.
