# Descubrir qué medir

1. **Contexto.** El paso 1 de «Medir algo nuevo». El cliente y sus datos salen de ahí; si no está dado de alta, sigue `client-context` y retoma.
2. **Alcance.** Se deduce del pedido; no preguntes de qué forma lo quiere.

   | El pedido | Qué se revisa |
   | --- | --- |
   | No habla de rutas | Las que descubra el inventario |
   | Nombra rutas | Solo esas. Lo que veas fuera se sugiere en una línea al final |
   | Describe una sección o un recorrido | Las rutas que deduzcas del sitio, de las notas y de lo publicado, que van arriba en la propuesta |

3. **Inventario.** Llama a `browser_inventory_routes` y repite con `nextOffset` hasta que no quede, con `routes` cuando el alcance ya está definido. En la primera llamada de un pedido nuevo usa `restart: true`, para no leer un recorrido viejo; al retomar el mismo pedido, no. No envía ni cambia nada. Lo que solo aparece al actuar, míralo con `browser_observe_page`. Lo que quede en `notPressed`, `skipped`, `needsSession` o `notReviewed` no está revisado: no lo des por visto. Para lo que el navegador del plugin no alcanza, sigue «El navegador de la persona» de `signals.md`.
4. **Lo que ya se mide.** Antes de proponer, compara con el catálogo (`gtm_query_catalog`), con `gtm_get_knowledge` y con el contexto y el mapa del cliente. Si la propiedad ya tiene workspace (`activeWorkspaceId`), mira también sus elementos; si no, no lo pidas todavía: abriría el diálogo del primer cambio antes del «sí». Se pide al empezar a construir. Lo que ya se mide no se crea otra vez.
5. **Filtro.** Aplica «Qué vale la pena medir» de `events.md`. Un componente que se repite entre rutas es un solo seguimiento.
6. **Una sola propuesta.** Antes de escribirla, decide el estilo, el SDK, las plataformas y las ambigüedades; lo que solo pueda decidir la persona va en ese mismo mensaje, con tu recomendación. Va por ruta, con lo recomendado marcado y lo descartado con su motivo. Una línea corta por evento, en palabras y sin nombres técnicos: la acción, cuándo cuenta, qué datos lleva y a qué plataformas llega; si todas van a las mismas, dilo una sola vez arriba. Di qué ya se mide y qué no se pudo revisar, por lo que mide y no por sus piezas: en la propuesta no se habla de tags, triggers ni variables, ni de lo que vas a reutilizar. Las demás preguntas van en ese mismo mensaje, al final los datos y la página de las pruebas con efectos, todas juntas. Sigue el modelo de `wording.md`. No es un visto bueno al plan: es la pregunta de qué medir, que la persona no dijo.
7. **Con un «sí»** se hace todo lo recomendado. La persona puede quitar, cambiar o rescatar algo descartado: aplica eso sin volver a proponer. Después sigue de corrido con un solo requerimiento, por cada evento los pasos 3 a 8 de «Medir algo nuevo» y, cuando todos estén construidos y registrados, el paso 9 una sola vez. Si aparece una prueba con efectos que no estaba autorizada, se pide una vez al final, con todas.
