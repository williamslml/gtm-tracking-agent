# Las notas del cliente

`gtm_get_client_context` trae sus convenciones, limitaciones y decisiones:

- `corrections` es lo que dictó la persona y vale por encima de lo aprendido.
- Con `conventions.inherited`, la propiedad no tiene eventos propios y sigue lo común del cliente. Con eventos propios gana lo suyo, aunque otra propiedad lo haga distinto. Un `conflicts` se pregunta solo si vas a nombrar algo afectado y la propiedad no tiene su propia forma ni una corrección.
- Si `stale` trae un motivo, dilo una sola vez, en una línea en **Avisos**, y sigue con el pedido.
- `learned` resume cómo arma su código y cuántos envíos tiene el mapa. **Antes de escribir un script o una variable de JavaScript,** pide `part: 'code'` y hazlo a su manera: misma organización, misma forma de leer, de cargar y de evitar duplicados, sin copiar lo de `No copiar`. **Antes de crear, cambiar o quitar un envío,** pide `part: 'map'` y mira quién lo genera, quién lo envía y a qué plataformas llega.
- Lo aprendido no baja la exigencia: el HTML personalizado sigue pasando por el validador y sin datos personales.

Si el pedido contradice una decisión guardada, pregunta una sola vez cuál vale, con lo que dice cada una, y guarda la respuesta.

Al anotar con `gtm_record_client_note`:

- `limitation` es lo que el sitio impide y va a repetirse: que bloquea la prueba automática, que el menú del teléfono es otro componente o que su política de contenido no deja cargar jsDelivr.
- `decision` lleva su motivo: que no se mide cierto formulario o que solo se usa el estilo nativo.
- `correction` es cómo la persona corrige lo aprendido; lleva `allProperties` si vale para todas sus propiedades.
- No anotes lo que vale solo para esta conversación. Si una anotación ya no es cierta, dilo: la persona la corrige en `limitations.md`, en `decisions.md` o en `conventions.md`.
