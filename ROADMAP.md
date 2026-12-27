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
| `learn` con dimensiones personalizadas | El análisis ya se probó con GTM y GA4 reales. Falta verlo en una propiedad de GA4 que tenga dimensiones personalizadas: la de prueba no tiene ninguna. |
| Clics tempranos | Medir en un sitio real con conexión lenta que el SDK repite los clics anteriores a su carga. |
| Bloques de lógica | Armar en un sitio real un evento con pasos, condiciones y vencimiento, y verlo llegar a GA4. |
| Prueba de cancelación del QA | `qa.service.test.ts` falla a veces con el equipo cargado: depende del tiempo. Hacerla determinista. |
