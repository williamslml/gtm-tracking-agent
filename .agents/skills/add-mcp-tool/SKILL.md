---
name: add-mcp-tool
description: Se activa al agregar o modificar una herramienta gtm_* o browser_*. Fuerza firma exacta de API.md, ubicación correcta en apps/backend/src/mcp/tools/, test correspondiente y sync con DATABASE.md.
---

# add-mcp-tool

Procedimiento obligatorio para agregar o modificar cualquier herramienta MCP (`gtm_*` o `browser_*`) de este proyecto.

## Cuándo se activa

- El usuario pide "agregar/crear/modificar una herramienta MCP" o nombra una herramienta `gtm_*`/`browser_*` por su nombre.
- Se va a editar cualquier archivo de `apps/backend/src/mcp/tools/`, `apps/backend/src/mcp/register-*.ts`, `apps/backend/src/mcp/schemas.ts` o `apps/backend/src/mcp/server.ts`.

## Checklist obligatorio, en orden

1. **Confirmar la firma exacta en `API.md`** (sección 6, "Herramientas MCP — lista completa y final"): nombre, parámetros, tipos y forma del retorno. No renombrar, no reordenar parámetros, no agregar parámetros "razonables" que no estén ahí. Si la herramienta que se pide no existe en `API.md`, decirlo explícitamente y preguntar antes de inventar una firma (regla de `AGENTS.md`).
2. **Si la herramienta lee o escribe una tabla nueva o distinta**, confirmar su esquema exacto en `DATABASE.md` antes de tocar el schema de Drizzle (`apps/backend/src/db/schema.ts` reexporta los módulos de `apps/backend/src/db/schema/*.ts`; la tabla va en el módulo de su área). Nunca duplicar DDL a mano: el schema de Drizzle es la única fuente para migraciones (`npm run db:generate`).
3. **Implementar la función** en el módulo de `apps/backend/src/mcp/tools/` que corresponda. Las `gtm_*` se importan siempre desde `gtm.tools.ts`, que reexporta todas; la implementación vive en `gtm.tools.ts` (lectura, workspaces, QA y validación), `gtm-write.tools.ts` (crear, editar, pausar y registrar pendientes), `gtm-delete.tools.ts` (borrar y adoptar), `gtm-templates.tools.ts` (plantillas, plataformas y SDK), `gtm-versions.tools.ts` (versiones, publicación y rollback) o `gtm-workspace-sync.tools.ts` (sincronización de workspaces); los chequeos compartidos de tags están en `gtm-tag-checks.ts`. Las `browser_*` van en `browser.tools.ts`. Reusar lo que ya existe en `apps/backend/src/gtm/client.ts` (punto de entrada de `GtmClient`, implementado en `gtm/gtm-client.ts` y `gtm/api/*.ts`), `apps/backend/src/gtm/mappers.ts`, `apps/backend/src/gtm/attribution.ts` y `apps/backend/src/browser/*` en vez de duplicar lógica. Los errores de integraciones externas se lanzan como `AppError` (ver `ERROR_HANDLING.md`), nunca como `Error` genérico.
4. **Registrar en el servidor MCP**: el Zod schema de input va en `apps/backend/src/mcp/schemas.ts` si se comparte; `server.registerTool(...)`, con una descripción clara para el modelo de IA, va en el `apps/backend/src/mcp/register-*.ts` del grupo (`register-gtm-workspace-tools.ts`, `register-gtm-setup-tools.ts`, `register-gtm-version-tools.ts` o `register-browser-tools.ts`), envuelto en `safeRun` (`mcp/safe-run.ts`); y el nombre se suma a `GTM_TOOL_NAMES` o `BROWSER_TOOL_NAMES` en `apps/backend/src/mcp/server.ts`.
   - **Escritorio (Stape)**: si la herramienta usa un método de la API de Tag Manager que todavía no se usaba, en escritorio pasa por `apps/backend/src/stape/tagmanager-facade.ts` y la lista permitida de `apps/backend/src/stape/policy.ts`. Si hace falta permitir una acción nueva en el camino `agent`, pasar antes el checklist de `.claude/rules/security.md` (sección «Conexión con Stape»).
5. **Test correspondiente en `apps/backend/tests/`**: un archivo por módulo, no por herramienta individual (ver la convención de `TESTING.md`). Si la herramienta tiene una regla de negocio no trivial (desambiguación, límites, validaciones), extraerla a una función pura exportada y testearla sin mockear `googleapis`, la base ni Playwright, siguiendo el patrón de `matchEntitiesByName`.
6. **Actualizar `DATABASE.md`** en el mismo cambio si se agregó o modificó una tabla. No dejarlo para después.
7. **Caso especial**: si la herramienta es `gtm_publish_version` o `gtm_rollback_to_version`, o toca `apps/backend/src/approval/`, pasar primero el checklist de `.claude/rules/security.md`. No continuar sin cumplirlo.
8. **Cerrar el cambio** corriendo `npx tsc --noEmit` (dentro de `apps/backend/`), `npm run lint` y `npm run test`. Los tres en verde antes de dar la tarea por terminada.

## Qué NO hacer

- No inventar nombres de herramientas, parámetros o tipos de retorno distintos a los de `API.md`.
- No dejar una herramienta a medio implementar sin anotar lo que falta en `ROADMAP.md`.
- No registrar la herramienta en el servidor MCP sin su test. El servidor MCP se testea de punta a punta (`InMemoryTransport` y un `Client` real del SDK), así que una herramienta sin test rompe la cobertura real del contrato.
