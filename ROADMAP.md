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
| Hooks | Probarlos en los modos `plan` y `acceptEdits`, y la confirmación (`ask`) en una sesión interactiva. |
| Cuota | Confirmar el formato real del error de cuota que devuelve Stape. |
| Tag que reenvía un evento a GA4 | En un sitio que manda datos a su propio servidor al hacer clic, la prueba de lo publicado queda sin comprobar. Revisarlo a mano o afinar qué pedidos del sitio se bloquean. |
| `learn` con GA4 real | Comprobar el formato de las dimensiones personalizadas que devuelve Stape. |
| Clics tempranos | Medir en un sitio real con conexión lenta que el SDK repite los clics anteriores a su carga. |
