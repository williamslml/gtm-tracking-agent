# CODING_STYLE.md

Estilo de código del proyecto: formateo, linting y convenciones de sintaxis.

## Configuración

- **ESLint 9 (flat config)** con el meta-paquete `typescript-eslint` (parser, plugin y configuraciones recomendadas). Configuración por paquete (`apps/backend/eslint.config.js`, `apps/frontend/eslint.config.mjs`): extiende `js.configs.recommended` y `tseslint.configs.recommended`, y termina con `eslint-config-prettier` para que ESLint no choque con Prettier.
- **Prettier** con `.prettierrc` en la raíz: comillas simples, punto y coma, `trailingComma: "es5"` y `printWidth: 120` (las firmas de las herramientas MCP llevan varios parámetros tipados).
- Regla propia: `@typescript-eslint/no-unused-vars` como warning con `argsIgnorePattern: '^_'`, para parámetros de interfaz que una implementación no usa.

## Cómo correrlo

```bash
npm run lint                                # ESLint del backend
npm run lint --workspace=apps/frontend      # ESLint del frontend
npm run format                              # prettier --write .
```

## Convenciones de sintaxis

- Imports relativos con extensión `.js` explícita (`./schema.js`, no `./schema`), requerida por `moduleResolution: NodeNext` aunque el archivo fuente sea `.ts`.
- Un módulo por responsabilidad, siguiendo `PROJECT_STRUCTURE.md`. Las utilidades transversales van en `apps/backend/src/lib/`. Cuando un archivo crece demasiado se divide por responsabilidad y el original queda como punto de entrada que reexporta (`gtm/client.ts`, `mcp/tools/gtm.tools.ts`, `db/schema.ts`, `gtm/platform-catalog.ts`), para no cambiar los imports ni los `vi.mock` de los tests.
- Los errores de integraciones externas (GTM, GA4, Stape, modelos de IA, correo) se lanzan como `AppError` (`apps/backend/src/lib/errors.ts`), nunca como `Error` genérico ni como objetos crudos del SDK (ver `ERROR_HANDLING.md`).
- Los módulos del proceso principal de Electron (`apps/desktop/src/*.cjs`) son CommonJS, porque Electron los carga sin paso de build.

## Orden de imports

Tres grupos separados por una línea en blanco, cada uno en orden alfabético por paquete o ruta:

```typescript
// 1. Externos (node_modules)
import { google, tagmanager_v2 } from 'googleapis';
import { z } from 'zod';

// 2. Internos por alias (el proyecto no tiene path aliases configurados;
//    si se agregan en tsconfig.json, van en este grupo).

// 3. Relativos, con .js explícito
import { getGtmClient } from '../gtm/client.js';
import { AppError } from '../lib/errors.js';
```

Si un módulo exporta valores y tipos, se usa un solo import combinado (`import { Foo, type Bar } from './x.js'`) en vez de dos líneas, salvo que `npm run format` lo reordene distinto (en ese caso manda su salida).

## async/await

- Siempre `async`/`await`, nunca cadenas de `.then()`/`.catch()`. La única excepción es un `.catch()` terminal en un punto de entrada (por ejemplo `startGtmMcpServer().catch(...)`) donde no hay `await` posible.
- Nunca una promesa suelta. Si el descarte es intencional (poco común), se marca con `void miPromesa()`.
- Los errores de operaciones externas se capturan con `try/catch` y se relanzan como `AppError` con `wrapGtmError` (GTM), `wrapGa4Error` (GA4) o `new AppError(...)`. Ninguna excepción cruda de un SDK externo sube sin envolver.
- `Promise.all` para operaciones independientes (por ejemplo `gtm_list_workspace_elements` pide tags, triggers y variables en paralelo); secuencial solo cuando hay dependencia real de datos.

## Convención de nombres

| Elemento | Convención | Ejemplo |
|---|---|---|
| Variables, funciones, parámetros | `camelCase` | `workspaceId`, `getOrCreateDefaultWorkspace` |
| Tipos, interfaces, clases, componentes React | `PascalCase` | `TagConfig`, `GtmClient`, `ChatBubble` |
| Herramientas MCP | `snake_case` con prefijo `gtm_`/`browser_`, exactas a `API.md` | `gtm_create_tag`, `browser_run_qa_suite` |
| Columnas y tablas de base de datos | `snake_case`, exactas a `DATABASE.md` | `active_workspace_id`, `pending_items` |
| Archivos `.ts`/`.tsx`/`.cjs` | `kebab-case` o el nombre del módulo en minúsculas | `route-interceptor.ts`, `client.ts`, `space-update.cjs` |
| Constantes de módulo fijas | `SCREAMING_SNAKE_CASE` | `AGENT_SCOPES`, `AGENT_NAME_PREFIX` |

Las reglas sobre marcas y nombres de producto en identificadores están en `CONVENTIONS.md`.
