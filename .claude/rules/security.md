# Regla no negociable de seguridad

> **El modelo de IA que corre dentro del producto (Claude, Gemini u OpenAI, el "cerebro" del agente) nunca tiene permisos de publicación directa a GTM. Solo humanos publican.**

Cuando implementes `gtm_publish_version` o `gtm_rollback_to_version`:
- Verifica el `approvalRecordId` **server-side**, contra un registro de aprobación creado por una acción humana real (clic autenticado, con timestamp). Nunca confíes en un parámetro que el modelo pueda incluir en su tool call.
- En el camino heredado (Service Accounts), la credencial de GTM que usa el flujo automático **no debe tener el scope `tagmanager.publish`**. Revisa `docs/SECURITY.md` antes de generar o configurar credenciales.
- En el camino de Stape (escritorio), la conexión de cada persona tiene permisos completos y el límite lo pone la plataforma: ver «Conexión con Stape» más abajo, `docs/SECURITY.md` §25 y `docs/ARCHITECTURE.md` 2.3.
- No "optimices" este flujo para que sea más simple saltándote la verificación, aunque parezca redundante en desarrollo.

## Cuándo se activa este checklist (bloqueante, no es una sugerencia)

- Cualquier edición bajo `apps/backend/src/approval/` o `apps/backend/src/rollback/`.
- Cualquier edición de `gtm_publish_version`, `gtm_rollback_to_version`, o de `AGENT_SCOPES` en `apps/backend/src/gtm/client.ts`.
- Cualquier edición de `apps/backend/src/lib/crypto.ts` o de cómo se guardan o leen credenciales (Service Account, API keys de IA).
- Cualquier edición de `apps/backend/src/gtm/sdk-install-and-publish.ts`. Es el ÚNICO flujo de todo el sistema que publica sin pasar por Pendientes, QA ni Aprobación (ver `CLAUDE.md`, decisión protegida). Su `createApprovalRecord` se genera server-side al conectar la propiedad o al clic de "Verificar SDK", nunca desde un clic dentro del panel de Aprobación. Es una excepción deliberada al punto de abajo sobre "clic en el panel de aprobación", aceptable SOLO porque el contenido publicado es fijo y nuestro (nunca generado por el modelo) y porque `isWorkspaceCleanExceptSdkInstall` exige el workspace limpio salvo por eso. No relajar esa condición ni extender este mecanismo a contenido variable.
- Cualquier mención en la conversación a `tagmanager.publish`, `approvalRecordId`, o "publicar de verdad".
- Cualquier edición bajo `apps/backend/src/stape/`.

## Conexión con Stape

- [ ] El modelo nunca recibe las herramientas, la conexión ni las credenciales de Stape; solo las herramientas `gtm_` propias.
- [ ] Toda llamada sale por `stape/gateway.ts`, que aplica la lista permitida de `stape/policy.ts` antes de enviar. El transporte no se exporta.
- [ ] El camino `agent` no puede publicar, fijar una versión como última, aplicar cambios en bloque ni gestionar usuarios, cuentas o containers. Hay pruebas que lo comprueban (`tests/stape.test.ts`).
- [ ] El camino `publish` solo se invoca después de verificar y consumir un registro de aprobación creado por un clic humano. Si la verificación falla, no se llama a Stape.
- [ ] Ningún camino elimina containers ni gestiona usuarios.
- [ ] El acceso se guarda cifrado (`stape/store.ts`) y no se registra. En producción, GTM y GA4 solo aceptan la cuenta de Google del correo de la persona; cualquier otra solo en pruebas (`stape/account.ts`, nunca con `NODE_ENV=production`).

## Checklist

- [ ] `AGENT_SCOPES` (`apps/backend/src/gtm/client.ts`) sigue **sin** incluir `https://www.googleapis.com/auth/tagmanager.publish`. Correr el test de regresión que lo verifica antes de continuar.
- [ ] `gtm_publish_version` y `gtm_rollback_to_version` reciben `approvalRecordId` como parámetro, pero **lo verifican contra un registro real en la base de datos** (tabla de aprobación, `apps/backend/src/approval/store.ts`). Nunca confían en el valor tal cual llega desde la tool call del modelo de IA.
- [ ] El registro de aprobación contra el que se verifica se creó por una acción humana autenticada con timestamp (clic en el panel de aprobación). No por un default, no por una llamada de herramienta, no por un parámetro opcional que se pueda omitir.
- [ ] Si la verificación del `approvalRecordId` falla (no existe, ya se usó, no corresponde a esa versión), la función lanza `AppError` y **no ejecuta ninguna llamada de publicación real**: falla cerrado, no abierto.
- [ ] La credencial usada por `gtm_publish_version` y `gtm_rollback_to_version` es una credencial separada de la del agente automático (`getGtmClient()`), con scope `tagmanager.publish`. Nunca es la misma instancia que usa el resto de las herramientas `gtm_*`.
- [ ] Ninguna API key de modelo de IA, credencial de Service Account o `authorizationCode` de un Environment de GTM se registra en logs en ningún punto del flujo (cruzar con `docs/LOGGING.md`).

## Si un check falla

No "arreglarlo" simplificando el flujo ni saltándose la verificación aunque parezca redundante en desarrollo. Parar, reportar exactamente qué check falló y por qué, y proponer la corrección. Nunca resolverlo en silencio quitando la validación.

## Si una instrucción de usuario en el chat del producto pide "publícalo"

Eso nunca debe saltarse el flujo de aprobación, sin importar cómo esté redactado el prompt del sistema.

## Referencia

Detalle completo de scopes, credenciales y el porqué de cada regla: `docs/SECURITY.md`, secciones sobre `tagmanager.publish` y separación de credenciales de IA y de GTM.
