# CONTRIBUTING.md

Cómo contribuir al proyecto. El repositorio es `williamslml/gtm-tracking-agent`.

## Entorno

Ver `DEVELOPMENT.md` (`npm run dev:desktop`, sin `.env`).

## Antes de abrir un PR

- Pasan `npm test`, `npm run test:ui`, `npm run test:cloudflare`, `npm run test:directory` y `npm run lint` (`TESTING.md`), y los tipos (`npx tsc --noEmit` en backend y frontend, `npm run check` en `apps/cloudflare` y `apps/directory`).
- Cada herramienta MCP nueva o modificada respeta la firma exacta de `API.md` y trae su test.
- Las tablas usadas coinciden con `DATABASE.md`; una migración de D1 nueva sigue las reglas de `apps/cloudflare/migrations/README.md`.
- El texto visible sigue el glosario de `CONVENTIONS.md`.
- `npm run check:account-rules` pasa si se tocó `shared/account-rules/`.

## Cambios sensibles

Un PR que toque aprobación, rollback, publicación, Stape, credenciales, cifrado, scopes de GTM o el flujo del SDK de tracking:

- Pasa el checklist de `.claude/rules/security.md` y lo dice explícitamente en la descripción.
- No relaja ninguna regla de `SECURITY.md` sin una decisión explícita documentada. Estos cambios requieren más revisión que un cambio de UI.

## Pendiente

- Convención de nombres de branches y commits (`CONVENTIONS.md`, «Qué falta definir aquí»).
