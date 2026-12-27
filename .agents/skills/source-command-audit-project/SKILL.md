---
name: "source-command-audit-project"
description: "Auditoría adversarial del código del plugin, de seguridad, contrato, pruebas y documentación."
---

# source-command-audit-project

Usa esta skill cuando la persona pida correr el comando `audit-project` (copia de `.claude/commands/audit-project.md` para Codex; las dos se mantienen iguales).

## Instrucciones del comando

Audita este repositorio. El objetivo es encontrar problemas reales y corregirlos, no confirmar que todo está bien. No es el comando `/gtm-tracking:audit`, que revisa un contenedor.

Revisa en este orden:

1. **Seguridad.** Pasa la lista de `.claude/rules/security.md` contra el código. Intenta romper cada punto: publicar por un camino indirecto, saltarse un diálogo, reutilizar una aprobación, llegar a una dirección interna, sacar un secreto en un error.
2. **Contrato.** Compara `docs/API.md` con `server/src/mcp/register/`: nombres, parámetros, tipo de acceso y diálogos. Las anotaciones deben decir la verdad.
3. **Fallos parciales.** Cancelación, dos sesiones a la vez, red caída, cuota agotada, archivo dañado, carpeta de notas ausente, conflicto en GTM. Nada debe quedar aprobado o publicado a medias sin aviso.
4. **QA y versiones.** Que un fallo no se presente como aprobado y que lo no comprobado se diga.
5. **Plugin.** Skills, hooks y manifiesto: que las herramientas que nombran existan y que haya nueve comandos.
6. **Código sin uso.** Funciones, dependencias, variables de entorno y textos que ya nada usa.
7. **Documentación.** Que `README.md`, `CLAUDE.md`, `AGENTS.md`, `docs/`, `.claude/` y `.agents/` coincidan con el código y que sus enlaces existan.

Por cada hallazgo, cita archivo y línea, di cómo se produce y corrígelo con una prueba. Si el arreglo es estructural, pregunta antes.

No uses contenedores reales, sitios en producción ni cuentas conectadas. No publiques nada.

Cierra con estas órdenes y muestra su resultado real:

```bash
npm run typecheck --workspace=server
npm run lint --workspace=server
npm run test --workspace=server
node sdk/build.cjs --check
node scripts/generate-references.mjs --check
node scripts/build-plugin.mjs --check
claude plugin validate ./plugin --strict
```
