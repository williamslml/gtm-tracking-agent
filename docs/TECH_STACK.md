# TECH_STACK.md

Tecnologías, frameworks y librerías del proyecto, con la razón de cada elección.

## 3. Stack técnico

### 3.1 Backend

| Pieza | Elección | Razón |
|---|---|---|
| Lenguaje y runtime | Node.js 22 + TypeScript | Mejor soporte de SDK oficiales (Anthropic, Google, OpenAI, `googleapis`) |
| Framework HTTP | **Fastify** | TypeScript primero, rápido, validación de esquemas integrada y apto para procesos de larga duración (navegador, colas) |
| ORM | **Drizzle** | Schema como código TypeScript, sin paso de generación de código, bundle mínimo |
| Base de datos | **SQLite** (`better-sqlite3`) | Una base local por persona; los datos compartidos viven en la D1 de cada espacio (`ARCHITECTURE.md` 2.2) |
| Cola de trabajos (QA y GA4) | Cola local persistente en SQLite (`jobs/local-scheduler.ts`) | Reintenta por item, no por workspace completo, y sobrevive a reinicios sin servicios externos |
| Reintentos con backoff | `p-retry`, `p-limit` | Recolección de GA4 y concurrencia acotada |
| Validación de esquemas | **Zod** | Se integra con Fastify, Drizzle y React Hook Form (mismo schema en cliente y servidor) |
| Logging | **Pino** (+ `pino-pretty` en desarrollo) | JSON estructurado, ver `LOGGING.md` |

### 3.2 Conexión con GTM, GA4 y navegador

| Pieza | Elección |
|---|---|
| Acceso a GTM y GA4 | Servidores MCP de **Stape** (`gtm-mcp.stape.io`, `mcp-google-analytics.stape.io`) con la cuenta de Google de cada persona, siempre a través de `stape/gateway.ts` y la lista permitida de `stape/policy.ts` (`SECURITY.md` §25, `ARCHITECTURE.md` 2.3) |
| Tipos de GTM | `googleapis` (Tag Manager API v2), usado como modelo de datos y por la clase `GtmClient` |
| Automatización de navegador | **Playwright** (Chromium), con intercepción nativa de `dataLayer`, red y consola |
| Selectores de elementos | `@medv/finder` |
| Validación de JS (Custom HTML) | **`acorn`** (parser AST) más reglas propias (`SECURITY.md` §20) |

### 3.3 Capa de modelos de IA

| Pieza | Elección |
|---|---|
| SDK unificado multiproveedor | **Vercel AI SDK** (`ai` + `@ai-sdk/anthropic` + `@ai-sdk/google` + `@ai-sdk/openai` + `@openrouter/ai-sdk-provider`): cambiar de proveedor es cambiar un string de modelo. Además, la suscripción de ChatGPT (`ai/chatgpt.ts`, `SECURITY.md` §27) |
| Cliente MCP | `experimental_createMCPClient()` de `@ai-sdk/mcp`, conectado al servidor MCP de herramientas de GTM |
| Servidor MCP de herramientas | `@modelcontextprotocol/sdk` (SDK oficial TypeScript) |
| Listado de modelos vigentes por proveedor | `@anthropic-ai/sdk`, `@google/genai`, `openai` (`ai/models-catalog.ts`) |
| Protección del chat contra inyección | `prompt-protection` (versión fija, ver `SECURITY.md` §23) |

`@anthropic-ai/sdk` está en `^0.30.0`, que no tiene el recurso `models` tipado; `ai/models-catalog.ts` usa `client.get('/v1/models')`. Si se sube el SDK, ese archivo puede pasar a `client.models.list()`.

### 3.4 Frontend

| Pieza | Elección | Razón |
|---|---|---|
| Framework | **Next.js 16** (App Router) + React 19 + TypeScript | Apps híbridas de chat y paneles |
| Componentes UI | **shadcn/ui** + Tailwind CSS 3.4 | Componentes copiados al proyecto, sin dependencia de versión externa |
| Tabla del Catálogo | **TanStack Table** + patrón Data Table de shadcn/ui | Headless, sin duplicar lógica de filtrado y orden |
| Estado del servidor | **TanStack Query** | Refresco en vivo de Pendientes, Catálogo e Historial |
| Formularios | **React Hook Form + Zod** | Mismo schema de validación en cliente y servidor |
| Diffs de Aprobación | **jsondiffpatch** (diff estructurado de tags y triggers) + `diff` (texto del Custom HTML) | Evita reconstruirlo a mano |
| Gráficas de Monitoreo | Copia del AreaChart de Tremor Raw en `components/charts/area-chart.tsx` (solo en esa pantalla, ver `CLAUDE.md`) | Sin dependencia externa de gráficas |
| Íconos | `lucide-react` | Ver la excepción en `CONVENTIONS.md` |

**Inspiración de diseño (no de nomenclatura):** el modo claro se inspira en la interfaz de Claude.ai (fondo cálido tipo crema, texto carbón, acento terracota suave) y el modo oscuro en la de Cursor (fondo casi negro con tinte frío, acento azul o púrpura desaturado). Es solo una referencia para la paleta: los tokens de tema (`--background`, `--primary`, etc., skill `ui-component`) se nombran por su rol, nunca por estas marcas (`CONVENTIONS.md`).

### 3.5 Correo

| Pieza | Elección |
|---|---|
| Envío | Interfaz genérica `EmailGateway` (`notifications/email-gateway.ts`); la implementación actual es **Resend** + **React Email** (`notifications/resend-gateway.ts`). Los avisos dentro de la app son el canal principal y el correo es opcional (`ARCHITECTURE.md` 2.3) |

### 3.6 Exportación del Catálogo

| Pieza | Elección | Razón |
|---|---|---|
| `.xlsx` | **exceljs** | MIT, API simple de columnas y filas. También está en `apps/frontend`: en el modo demo el archivo se arma en el cliente (`lib/catalog-export.ts`) |
| `.csv` | Generación manual | Formato simple, no justifica una dependencia (`catalog/export.ts`) |

### 3.7 Seguridad

| Pieza | Elección |
|---|---|
| Cifrado en reposo de API keys de modelos | `crypto` nativo de Node (AES-256-GCM) |
| Cifrado del historial de chat privado | AES-256-GCM en el proceso principal de Electron y `safeStorage` para la clave local (`ARCHITECTURE.md` 2.2) |
| Validación de Custom HTML | `acorn` + reglas propias (`SECURITY.md` §20) |

### 3.8 Testing

| Pieza | Elección |
|---|---|
| Unit e integración | **Vitest** en backend, frontend (jsdom + React Testing Library), Worker del espacio y directorio |
| E2E de la app | Sin suite automatizada; verificación manual (`TESTING.md`) |

### 3.9 Despliegue

No hay servidor propio: cada espacio usa su Worker y su D1 en Cloudflare y la app corre en el equipo de cada persona (`DEPLOYMENT.md`).

### 3.10 Escritorio

| Pieza | Elección |
|---|---|
| Contenedor de escritorio | **Electron 45** + **Electron Forge** (maker Squirrel.Windows), `apps/desktop/` |
| Servicio del espacio | **Cloudflare Worker + D1** por espacio, con **Hono** y `jose` (firma de cada dispositivo), `apps/cloudflare/` |
| Identidad | Cuentas propias con correo y contraseña: Argon2id con `@noble/hashes` (JavaScript puro, RFC 9106) en el proceso principal de Electron, porque Electron usa BoringSSL y no incluye `crypto.argon2Sync`; HMAC en el Worker del espacio; directorio mínimo `apps/directory` (Worker + D1 con **Hono**); token local Ed25519 que el backend valida en `lib/desktop-token.ts`. Sin servicios de identidad externos |
| Datos locales | SQLite por persona en `%LOCALAPPDATA%\GTM Tracking Agent\data.sqlite` |
| Herramientas de Cloudflare | **Wrangler** (sesión de quien organiza el espacio, sin cliente OAuth propio) |
