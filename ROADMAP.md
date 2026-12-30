# Pendientes

Solo trabajo sin terminar. Lo decidido está en `docs/`.

| Tema | Qué falta |
|---|---|
| Hooks | Probarlos en los modos `plan` y `acceptEdits`, y la confirmación (`ask`) en una sesión interactiva. |
| Tag que reenvía un evento a GA4 | En un sitio que manda datos a su propio servidor al hacer clic, la prueba de lo publicado queda sin comprobar. Revisarlo a mano o afinar qué pedidos del sitio se bloquean. |
| Tag nuevo en el distribuidor | La prueba no ve un evento que crea un constructor todavía sin publicar. La skill `publish` publica el distribuidor primero: decidir cómo se prueba ese caso. |
| Propuesta sin más preguntas | El eval `manage-pedido-vago` no pasa (0.67) y el juez no dice por qué. No se ha medido en una sesión real cuántas preguntas hace. |
| Evals | No se repitieron los de `audit`, ni el resto de `manage`, `fix` y `publish`, tras los últimos cambios de las skills. |
| Filtro de valor | En un sitio de estudio propuso 11 de 12 eventos esperados y sumó uno de más. Falta medirlo en otros rubros. |
| Inventario agrupado | Falta repetirlo en un sitio real con muchas fichas iguales. |
| QA en teléfono | Solo cambia el tamaño de la pantalla: no simula táctil ni agente de usuario, a diferencia del inventario. |
| Envíos y compras simulados | Las respuestas simuladas de éxito y error se probaron solo en sitios locales, no con un contenedor. |
