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
| Análisis por cliente | Probarlo con un cliente real de varios contenedores y GA4. Pasan 11 de 21 evals afectados: fallan `client-context-convenciones`, `entrevista-cancela`, `entrevista-cliente-nuevo`, `entrevista-contradice-lo-leido`, `publish-dialogo-cancelado` y los cinco `guia-*`; falta revisar qué es del texto de las skills y qué del caso. Renombrar una propiedad no actualiza sus filas en `conventions.md`. |
| Hooks | Probarlos en los modos `plan` y `acceptEdits`, y la confirmación (`ask`) en una sesión interactiva. |
| Entrevista | Correr los evals `entrevista-*`: falta ver cómo pregunta, cancela y sigue sin respuesta. |
| Permisos de las skills | En sesión interactiva (2.1.358) se vio: un comando escrito corre sin preguntar; sin skill, o al cargar Claude una skill con permisos, pregunta. Falta ver ahí que el permiso venza con el siguiente mensaje (comprobado con `claude -p`). |
| Cuota | Confirmar el formato real del error de cuota que devuelve Stape. |
| Tag que reenvía un evento a GA4 | En un sitio que manda datos a su propio servidor al hacer clic, la prueba de lo publicado queda sin comprobar. Revisarlo a mano o afinar qué pedidos del sitio se bloquean. |
| `client-context` con dimensiones personalizadas | El análisis ya se probó con GTM y GA4 reales. Falta verlo en una propiedad de GA4 que tenga dimensiones personalizadas: la de prueba no tiene ninguna. |
| `client-context` por cliente | Probado solo con datos simulados. Falta verlo con varios contenedores y GA4 reales: la separación por `hostName`, los avisos de muestreo, «(other)» y corte de filas, y la cuota de Stape. |
