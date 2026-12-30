# Pendientes

Solo trabajo sin terminar. Lo decidido está en `docs/`.

## Antes de usarlo con clientes

| Tarea | Qué falta |
|---|---|
| SDK en un sitio real | Migrar a jsDelivr un sitio que cargue el SDK desde otra dirección. |
| Autorización de Stape | Confirmar con Stape que un plugin público puede usar sus servidores MCP. |

## Sin comprobar

| Tema | Qué falta |
|---|---|
| Análisis por cliente | Probarlo en una sesión real con un cliente de varios contenedores y GA4, la carpeta en un Drive compartido, el cambio entre dos cuentas de Google y un archivo de implementación en Excel, Word o PDF. Los evals pasaron con una sola pasada. |
| Hooks | Probarlos en los modos `plan` y `acceptEdits`, y la confirmación (`ask`) en una sesión interactiva. |
| Entrevista | Ver en una sesión real cómo pregunta, cancela y sigue sin respuesta. |
| Permisos de `client-context` | Propuesta sin decidir: preaprobar `gtm_set_client_scope` y `gtm_link_ga4`. Solo evita preguntas si el mismo mensaje que abre el comando ya dice qué es del cliente; tras una respuesta, el permiso de la skill ya venció. |
| Permisos de las skills | En sesión interactiva (2.1.358) se vio: un comando escrito corre sin preguntar; sin skill, o al cargar Claude una skill con permisos, pregunta. Falta ver ahí que el permiso venza con el siguiente mensaje (comprobado con `claude -p`). |
| Cuota | Confirmar el formato real del error de cuota que devuelve Stape. |
| Tag que reenvía un evento a GA4 | En un sitio que manda datos a su propio servidor al hacer clic, la prueba de lo publicado queda sin comprobar. Revisarlo a mano o afinar qué pedidos del sitio se bloquean. |
| `client-context` con dimensiones personalizadas | El análisis ya se probó con GTM y GA4 reales. Falta verlo en una propiedad de GA4 que tenga dimensiones personalizadas: la de prueba no tiene ninguna. |
| `client-context` por cliente | Probado solo con datos simulados. Falta verlo con varios contenedores y GA4 reales: la separación por `hostName`, la dirección de instalación de cada contenedor, los avisos de muestreo, «(other)» y corte de filas, y la cuota de Stape. También `gtm_find_container_sites` con contenedores sin registrar y los eventos clave del mapa con una GA4 que los tenga. |
| Tag nuevo en el distribuidor | La prueba no ve un evento que crea un constructor todavía sin publicar. La skill `publish` publica el distribuidor primero: decidir cómo se prueba ese caso. |
| Propuesta sin más preguntas | El eval `manage-pedido-vago` no pasa (0.67) y el juez no dice por qué. No se ha medido en una sesión real cuántas preguntas hace. |
| Evals | No se repitieron los de `audit`, ni el resto de `manage`, `fix` y `publish`, tras los últimos cambios de las skills. |
| Filtro de valor | En un sitio de estudio propuso 11 de 12 eventos esperados y sumó uno de más. Falta medirlo en otros rubros. |
| Inventario agrupado | Falta repetirlo en un sitio real con muchas fichas iguales. |
| QA en teléfono | Solo cambia el tamaño de la pantalla: no simula táctil ni agente de usuario, a diferencia del inventario. |
| Envíos y compras simulados | Las respuestas simuladas de éxito y error se probaron solo en sitios locales, no con un contenedor. |
| Navegador de la persona | El camino por Chrome está en las skills y no se probó. |
