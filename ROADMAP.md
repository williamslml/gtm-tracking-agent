# Pendientes

Solo trabajo sin terminar. Lo decidido está en `docs/`.

| Tema | Qué falta |
|---|---|
| Tag que reenvía un evento a GA4 | En un sitio que manda datos a su propio servidor al hacer clic, la prueba de lo publicado queda sin comprobar. Revisarlo a mano o afinar qué pedidos del sitio se bloquean. |
| Tag nuevo en el distribuidor | La prueba no ve un evento que crea un constructor todavía sin publicar. La skill `publish` publica el distribuidor primero: decidir cómo se prueba ese caso. |
| Evals | De `audit`, `manage`, `fix` y `publish` quedan `audit-del-sitio` sin pasar (0.75, el juez no dice por qué), `manage-de-punta-a-punta` sin pasar (0.8, los mocks de listado no muestran el tag creado) y `manage-renombrar-evento`, `manage-respeta-limitaciones` y `manage-senal-de-resultado` sin juzgar por el tope de gasto. |
| QA en teléfono | Solo cambia el tamaño de la pantalla: no simula táctil ni agente de usuario, a diferencia del inventario. |
| Envíos y compras simulados | Las respuestas simuladas de éxito y error se probaron solo en sitios locales, no con un contenedor. |
