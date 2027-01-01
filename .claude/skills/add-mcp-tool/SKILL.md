---
name: add-mcp-tool
description: Se activa al agregar o modificar una herramienta gtm_* o browser_* del servidor MCP. Fija el orden de trabajo, con la firma en docs/API.md, el registro en server/src/mcp/register, la prueba y el empaquetado.
---

# add-mcp-tool

Úsala al agregar, cambiar o quitar una herramienta, o al editar `server/src/mcp/`.

## Pasos

1. **Firma.** Búscala en `docs/API.md`. Nombre y parámetros son exactos. Si no existe, pregunta antes de inventarla; con el visto bueno, escríbela ahí primero, con su letra: `L`, `P`, `G` o `B`, y `D` si pide un diálogo.
2. **Seguridad.** Si usa una acción nueva de GTM o GA4, hay que agregarla a `server/src/stape/policy.ts`: pasa antes la lista de `.claude/rules/security.md`. Publicar existe solo en `gtm_publish_version`: no agregues otro camino.
3. **Lógica.** Va en el módulo de su área (`gtm/`, `qa/`, `catalog/`, `audit/`, `ga4/`…) o en `server/src/mcp/tools/`. Reutiliza `getGtmClient()` y `getProperty()` de `gtm/client.ts`. Lo que decide, en una función pura. Los errores para la persona son `AppError`.
4. **Registro.** En el archivo de su grupo en `server/src/mcp/register/`:

   ```ts
   tool('gtm_example', {
     title: 'Texto breve',
     description: 'Qué hace, cuándo usarla y qué no hace.',
     input: { propertyAlias: aliasParam },
     access: 'read',
     run: ({ propertyAlias }) => example(propertyAlias),
   });
   ```

   - `access`: `read` (`L`), `local` (`P`), `write` (`G`) o `delete` (`B`). De ahí salen las anotaciones, la confirmación de la primera escritura y el turno de la propiedad.
   - `idempotent` y `destructive` solo si son ciertos.
   - `ownLock` si la operación toma el turno por su cuenta.
   - `ask` (en el contexto) para lo que debe confirmar la persona. Nunca un parámetro como `confirmed`.
   - Usa `operation` para el progreso y la cancelación en lo que tarda, y `paginate` en las listas largas.
   - Los esquemas compartidos van en `server/src/mcp/schemas.ts`, con límites de tamaño.

5. **Datos.** Si guarda algo nuevo, va en `server/src/store/` y en `docs/DATA.md`.
6. **Pruebas.** En `server/tests/`, un archivo por módulo, sin red: el caso normal, el error y el límite que justifica la herramienta.
7. **Skills.** Toda herramienta se nombra en alguna skill de `plugin/skills/`, con cuándo usarla. Si cambia cómo se usa, actualízala. Quitar una herramienta se muestra antes a la persona y necesita su sí.
8. **Cierre.**

   ```bash
   npm run build
   npm run check
   ```

## No hacer

- Agregar parámetros que no están en `docs/API.md`.
- Escribir en la salida estándar: solo lleva el protocolo MCP.
- Devolver secretos o respuestas completas de GTM cuando alcanza un resumen.
- Dejar una herramienta a medias o sin ninguna skill que la use.
