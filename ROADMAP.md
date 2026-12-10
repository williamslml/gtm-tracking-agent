# Roadmap

Trabajo pendiente de GTM Tracking Agent, por prioridad. Las decisiones vigentes están en `docs/` (escritorio en [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) 2.2 y 2.3, seguridad en [`docs/SECURITY.md`](docs/SECURITY.md) §25 a §29). Cuando algo de esta lista se termina, se quita de aquí y lo que se decidió queda en `docs/`.

## Ahora

| Tarea | Descripción | Referencia |
|---|---|---|
| Prueba de escritura y publicación | En un container de prueba: agregarlo, crear un tag desde el chat, crear una versión, QA, publicar con un clic de una persona y revertir. La publicación la hace una persona. | [SECURITY §25](docs/SECURITY.md) |
| Prueba con dos containers | Conectar Stape y los dos containers de prueba, y comprobar roles, alcance, QA cruzado y publicación por propiedad. | [ARCHITECTURE 12.5](docs/ARCHITECTURE.md) |
| Creaciones interrumpidas sin rastro | No se puede retomar una creación sin registro local y sin marca, y una D1 interrumpida antes de escribir la marca, sin carpeta local, no se reconoce como propia. | [ARCHITECTURE 2.2](docs/ARCHITECTURE.md) |
| Carpeta local interrumpida | Una carpeta local `interrupted` sin recursos en Cloudflare no tiene forma de limpiarse desde la interfaz. | [ARCHITECTURE 2.2](docs/ARCHITECTURE.md) |

## Siguiente

| Tarea | Descripción | Referencia |
|---|---|---|
| GA4 mediante Stape | Probar la lectura con la conexión de Analytics activa y resolver el ID de medición sin flujos de datos. | [ARCHITECTURE 2.3](docs/ARCHITECTURE.md) |
| Pantallas sin Better Auth | Reemplazar en escritorio lo que dependía de Better Auth: organizaciones, integrantes, detalle de cada propiedad (SDK, plataformas, nombre), chat por usuario y selector de propiedades. | [ARCHITECTURE 2.2](docs/ARCHITECTURE.md) |
| Sincronización del equipo | Almacén local y pantalla de «Actualizar del equipo» y «Compartir cambios», con conflictos visibles y cada documento limitado por los permisos del espacio. El Worker ya expone las rutas. | [ARQUITECTURA_SQLITE_LOCAL_Y_SINCRONIZACION](docs/ARQUITECTURA_SQLITE_LOCAL_Y_SINCRONIZACION.md) |
| Aprobaciones del espacio en el panel | La aprobación debe nacer de un clic atendido por el proceso principal y registrarse en el Worker del espacio. | [SECURITY §26](docs/SECURITY.md) |
| Claves de IA protegidas por Windows | Guardar las claves de IA con la protección de Windows, sin una clave de servidor en variables de entorno. | [SECURITY §15.4](docs/SECURITY.md) |
| Auditoría de escrituras por Stape | Registrar cada escritura que sale por el camino `agent` o `publish`. | [SECURITY §25](docs/SECURITY.md) |
| Arranque y cierre estables | Electron abre siempre en la pantalla de acceso, cierra limpio, con IPC seguro y datos por perfil de Windows. | [ARCHITECTURE 2.2](docs/ARCHITECTURE.md) |
| Límite de peticiones y recuperación del Propietario | Límite de peticiones en el Worker del espacio y forma de recuperar el acceso del Propietario. | [SECURITY §26](docs/SECURITY.md) |
| Migración de funciones restantes | Notificaciones, exportaciones, selección de elementos y enlaces externos en escritorio, con paridad comprobada con datos de prueba. | [ARCHITECTURE 2.3](docs/ARCHITECTURE.md) |

## Pruebas reales pendientes

Funciones con pruebas automáticas que todavía no se comprobaron en condiciones reales.

| Tarea | Descripción | Referencia |
|---|---|---|
| Cuentas en Electron | Registro, inicio de sesión, invitación, restablecimiento y «Mantener la sesión iniciada» desde la app abierta de punta a punta. | [SECURITY §26](docs/SECURITY.md) |
| Chat privado en dos equipos | Sincronización entre dos computadoras reales con `safeStorage` real. | [ARCHITECTURE 2.2](docs/ARCHITECTURE.md) |
| Espacios entre dos personas | Dos personas en equipos distintos crean, se unen y se revocan sin cruzar espacios. | [SECURITY §26](docs/SECURITY.md) |
| Actualización de espacios | Probar «Actualizar» contra una cuenta real de Cloudflare. | [ARCHITECTURE 2.2](docs/ARCHITECTURE.md), [SECURITY §28](docs/SECURITY.md) |
| Ciclo de vida de espacios en Cloudflare real | Formatos de la salida JSON de Wrangler, `wrangler rollback --yes` sin interacción, eliminar sin `wrangler.toml`, propagación de `/gtm-agent-space` y el panel de detección en tema claro y oscuro. | [ARCHITECTURE 2.2](docs/ARCHITECTURE.md), [SECURITY §28](docs/SECURITY.md) |
| SDK por espacio en Cloudflare real | Comprobar con una cuenta real que `[assets]` con `run_worker_first = false` sirve `/sdk/v1/*` sin invocar el Worker, que `_headers` aplica `Content-Type`, CORS, `nosniff` y `Cache-Control`, que `wrangler rollback` también devuelve los archivos y que «Actualizar SDK» publica y comprueba lo servido. | [ARCHITECTURE 7.7](docs/ARCHITECTURE.md), [SECURITY §29](docs/SECURITY.md) |
| «Actualizar SDK» de punta a punta | Probar «Actualizar SDK» desde la app contra un espacio. El repositorio es público, así que la app lee los releases sin token. | [SECURITY §29](docs/SECURITY.md), [sdk/README](sdk/README.md) |
| Tarjetas del chat con un modelo real | Las tarjetas de proceso solo se probaron con respuestas simuladas. | [REQUIREMENTS 1.5](docs/REQUIREMENTS.md) |
| Cierre de conversación y «Corregir un evento» | Comprobar con una publicación real. | [ARCHITECTURE 7.14](docs/ARCHITECTURE.md) |
| Validación en vivo del Catálogo | Probar contra un sitio real (hoy con navegador y correo simulados). | [ARCHITECTURE 7.14](docs/ARCHITECTURE.md) |
| Etiquetado nativo | Parámetros de Element Visibility y Scroll Depth, `gtm_built_in_variable.create` por Stape y QA de punta a punta de un evento nativo en un container real. | [ARCHITECTURE 7.13](docs/ARCHITECTURE.md) |
| Velocidad, cuota y publicación parcial con Stape real | Medir cuánto bajan Pendientes y Aprobación con la lectura en paralelo (si Stape serializa por su cupo de 2,5 s la ganancia será menor), provocar un error de cuota para ver el formato real de `Retry-After`, y publicar un subconjunto marcado en un container de prueba para confirmar que lo no marcado queda pausado. | [ARCHITECTURE 2.3](docs/ARCHITECTURE.md), [ARCHITECTURE 12.4](docs/ARCHITECTURE.md) |
| Suscripción de ChatGPT | Probar el flujo con una cuenta real. | [SECURITY §27](docs/SECURITY.md) |

## Después

| Tarea | Descripción | Referencia |
|---|---|---|
| Paridad y retiro de la web | Comparar la matriz de funciones y permisos, incluido el modo demo, y retirar Better Auth, las rutas web y las credenciales antiguas. | [ARCHITECTURE 2.3](docs/ARCHITECTURE.md) |
| Autorización de Stape | Enviar la solicitud de autorización a Stape antes de distribuir la app (la envía una persona). | [SECURITY §25](docs/SECURITY.md) |
| Migraciones destructivas del espacio | La primera que borre o renombre algo necesita un plan en dos versiones: una deja de usarlo y otra posterior lo borra. | [ARCHITECTURE 2.2](docs/ARCHITECTURE.md) |
| Bindings sin uso | El manifiesto admite KV, R2 y colas, pero ningún Worker los usa todavía. | [ARCHITECTURE 2.2](docs/ARCHITECTURE.md) |
| Instalador y distribución | Runtime incluido, instalador, actualización segura y GitHub Releases, sin secretos en el instalador. Una persona sin conocimientos técnicos instala, entra y actualiza sin consola. | [DEPLOYMENT](docs/DEPLOYMENT.md) |
| SDK de la app en el instalador | El paquete del SDK que trae la app se construye con esbuild al crear o actualizar un espacio; el instalador debe traerlo ya construido. | [DEPLOYMENT](docs/DEPLOYMENT.md) |
| Almacenamiento seguro asíncrono | Electron marcó como obsoletos `safeStorage.encryptString` y `decryptString`. Pasar a las variantes asíncronas en `chat-key-store`, `identity-store`, `space-proof-keys` y la invitación pendiente de `main`, con prueba de migración de lo ya guardado. Toca llaves, así que pasa por la lista de `security.md`. | [SECURITY §26](docs/SECURITY.md) |
| Wrangler con Node 25 en Windows | Tras un error, Wrangler puede cerrar con «Assertion failed … async.c» y tapar el motivo real. El actualizador lee primero la salida normal; falta fijar una versión de Node compatible en el instalador. | [DEPLOYMENT](docs/DEPLOYMENT.md) |
| Diff de Aprobación lento | Con más de 20 cambios pendientes en el workspace, el diff tarda en abrir. Medir y paginar o cargar por entidad. | [ARCHITECTURE](docs/ARCHITECTURE.md) |
| Buscador de botones tipo enlace | `find_element` del QA no reconoce botones con estilo de enlace. Ampliar los selectores. | [ARCHITECTURE 7.2](docs/ARCHITECTURE.md) |
| Quitar la compatibilidad con el nombre anterior | El producto acepta durante una versión los identificadores `relay-*` del nombre anterior. Con el Worker 8, borrar `relay_space_meta` y `relay_sdk_install` (ya copiadas a `gtm_agent_*` en la migración `0009`) y quitar de la app: la ruta `/relay-space`, `X-Relay-Proof`, la marca `relay-space`, los enlaces `relay-app://`, `relay-owner-v1`, `relay-chat-key-v1`, los recursos `relay-*` y el encabezado `relay-tracking-sdk` de los releases anteriores. `relay-account-v1` (derivación de la contraseña) nunca se renombra. | [migraciones](apps/cloudflare/migrations/README.md) |
