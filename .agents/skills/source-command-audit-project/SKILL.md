---
name: "source-command-audit-project"
description: "Auditoría adversarial de backend y frontend: completitud, seguridad y que no haya nada roto."
---

# source-command-audit-project

Usa esta skill cuando la persona pida correr el comando `audit-project` (copia de `.claude/commands/audit-project.md` para Codex; las dos se mantienen iguales).

## Instrucciones del comando

Audita `apps/backend/` y `apps/frontend/` de este proyecto, y también `apps/desktop/`, `apps/cloudflare/` y `apps/directory/` cuando el cambio los toque. No es una revisión superficial: el objetivo es encontrar problemas reales y corregirlos, no confirmar que "todo está bien".

Cubre, en este orden:

1. **Completitud contra el diseño**: relee `docs/REQUIREMENTS.md` y las secciones de `docs/ARCHITECTURE.md` que correspondan, y confirma que cada función que se declara construida realmente tiene su código, su ruta HTTP o tool MCP, y su test. Lo pendiente está en `ROADMAP.md`. Presta atención especial a piezas que se declaran o registran (`inngest.send`, un endpoint nuevo) pero cuyo lado receptor (`serve()`, un handler) nunca se conectó.
2. **Seguridad**: pasa el checklist de `.claude/rules/security.md` contra el estado actual de `apps/backend/src/approval/`, `apps/backend/src/rollback/`, `AGENT_SCOPES`/`PUBLISH_SCOPES` en `apps/backend/src/gtm/client.ts`, `apps/backend/src/gtm/sdk-install-and-publish.ts` y `apps/backend/src/stape/` (sección «Conexión con Stape» del mismo checklist).
3. **Frontend**: revisa los hooks de `apps/frontend/hooks/*` (manejo de error consistente, invalidación de queries correcta tras cada mutación), accesibilidad de diálogos y drawer, y renderizado defensivo de campos opcionales.
4. **Documentación desactualizada**: busca referencias a rutas, variables de entorno o decisiones de arquitectura en `docs/*.md`, `ROADMAP.md`, `CLAUDE.md`, `AGENTS.md`, `.claude/` y `.agents/` que ya no coincidan con el código real (`ROADMAP.md` solo lista trabajo pendiente; las decisiones están en `docs/`).
5. **No regresión en vivo**: para la app de escritorio, `npm run dev:desktop` y recorre las pantallas reales. Mientras el código web exista, levanta también `npm run dev` y `npm run dev:ui`, entra a `/login`, pestaña "Registrarme" (email, contraseña, nombre de usuario y nombre de organización; siempre crea una organización nueva, ver `components/login-panel.tsx`) para crear una cuenta de prueba, y recorre las pantallas con Playwright. No alcanza con que los tests unitarios pasen.

Para cada hallazgo real: cita archivo:línea y el escenario concreto que lo dispara, y corrígelo. Si el arreglo es grande, detente y pregunta antes de tocar algo estructural. Cierra corriendo `npm run test`, `npm run test:ui`, `npm run test:cloudflare`, `npm run test:directory`, `npx tsc --noEmit` en backend y frontend, `npm run lint` y `npm run build`, todos en verde antes de dar la auditoría por terminada. Apaga los dev servers al final.
