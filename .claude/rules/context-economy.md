# Economía de contexto

Este proyecto tiene varios archivos `.md` largos (`docs/ARCHITECTURE.md`, `docs/API.md`, `docs/DATABASE.md`, `docs/SECURITY.md`) y un código grande. Volcar contenido innecesario a la conversación agota el contexto más rápido y fuerza compactaciones que pierden detalle. Reglas para evitarlo:

## Leer con precisión, no por completo

- Antes de `Read` de un archivo grande, preferir `Grep` para ubicar la sección exacta (número de línea, encabezado) y después `Read` solo esa porción con `offset`/`limit`.
- Para los `.md` de diseño en `docs/`: releer solo la sección relevante a la tarea o herramienta en curso (esto ya lo pide `CLAUDE.md`), no el archivo entero cada vez.
- No releer un archivo que se acaba de escribir o editar en este mismo turno. El resultado de `Write`/`Edit` ya confirma el contenido; si hace falta el contenido exacto más adelante, viene de la conversación, no de un `Read` repetido.

## No dupliques contenido grande en la respuesta

- No pegues el contenido completo de un archivo largo en la respuesta al usuario cuando un resumen o un `path:línea` alcanza para que lo ubique.
- Al mostrar código nuevo, mostrar el fragmento relevante, no el archivo entero, salvo que el usuario pida explícitamente verlo completo.

## Delegar investigación pesada, no resultados que vas a necesitar

- Si una pregunta requiere explorar mucho código o muchos archivos solo para llegar a una conclusión corta (por ejemplo, "¿dónde se usa X en todo el repo?" o "¿qué falta para la tarea Y?"), considerar un fork (`Agent` con `subagent_type: "fork"`) para que la exploración no quede en el contexto principal. El fork comparte el historial de la conversación y devuelve solo la conclusión.
- No usar forks para ediciones de código que tú mismo vas a revisar en el mismo turno, porque ahí el costo de coordinar el fork supera el ahorro.

## Evitar releer para "verificar"

- Después de `Edit`/`Write`, confiar en la confirmación de la herramienta en vez de volver a leer el archivo para chequear que el cambio quedó bien (la herramienta ya falla si el `old_string` no coincidía).
- Verificar con `tsc`/`eslint`/`vitest` (señal barata y determinística) antes que con lecturas manuales repetidas del código.

## Cuándo NO aplica

Estas reglas nunca justifican saltarse una lectura que `CLAUDE.md` pide explícitamente antes de codear (releer `docs/ARCHITECTURE.md`, `docs/API.md` y `docs/DATABASE.md` al empezar una tarea). Ahí la precisión de la firma importa más que el ahorro de tokens; la regla es leer la sección exacta, no evitar leerla.
