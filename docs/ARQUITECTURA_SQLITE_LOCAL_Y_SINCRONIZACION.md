# SQLite local y sincronización del equipo

Diseño de la «Sincronización del equipo» (`ROADMAP.md`): cómo se reparten los datos entre la SQLite local de cada persona y el Worker y D1 de cada espacio, y cómo se sincronizan. Se apoya en la arquitectura de escritorio (`ARCHITECTURE.md` 2.2 y 2.3, `SECURITY.md` §25 a §28), que manda si algo difiere.

Lo que ya existe en el Worker (membresía, invitaciones, documentos compartidos con versión, cursor de cambios, idempotencia, aprobaciones y auditoría) está en `apps/cloudflare/migrations/README.md`. Falta el almacén local de los datos compartidos y la pantalla de «Actualizar del equipo» y «Compartir cambios».

## 1. Autoridad de cada dato

Cada persona tiene su SQLite local, aislada por cuenta y por perfil de Windows. Cada espacio tiene su Worker y su D1 en la cuenta de Cloudflare del Propietario; los Integrantes no necesitan Cloudflare. El espacio no guarda conexiones ni credenciales de Google: GTM y GA4 van por la conexión de Stape de cada persona, desde su backend local. Las SQLite nunca se comparten como archivo; los datos viajan por la API firmada del Worker.

| Dato | Fuente de verdad | Tratamiento local |
|---|---|---|
| Preferencias del equipo y borradores no enviados | El equipo | SQLite local, editable sin conexión, indicando que solo existe en ese equipo |
| Historial de chat privado | El Worker, cifrado de punta a punta | Ya implementado y separado de esta sincronización (`ARCHITECTURE.md` 2.2) |
| Chat compartido | El Worker, solo las conversaciones que la persona decide compartir | Copia limitada; los chats son privados salvo acción explícita |
| Datos compartidos del espacio: configuración, pendientes, contratos de evento, alertas y catálogo (`shared_documents`) | El Worker y la D1 del espacio | Copia local; visibles para los integrantes activos, con verificación en el Worker en cada solicitud |
| Membresía, invitaciones, aprobaciones y auditoría | El Worker | Se muestran; se modifican solo en línea |
| Acciones sobre GTM y GA4 | Google, mediante la conexión de Stape de la persona | Siempre por `stape/gateway.ts` y `stape/policy.ts`; Google valida los permisos de esa cuenta |
| Recolección de GA4 y alertas | La SQLite local de quien tiene la propiedad de GA4 vinculada | Corre mientras la app está abierta y recupera huecos al abrir (`ARCHITECTURE.md` 2.3); los resultados que se compartan viajan como documentos del espacio |
| QA y evidencias | El equipo que corre el navegador | Estado temporal; un resultado no se marca completado hasta confirmarlo |
| Credenciales (API keys de IA, ChatGPT, acceso de Stape) | El equipo de la persona, cifradas | Nunca se sincronizan ni se comparten |

La membresía da acceso solo a los datos compartidos del espacio; no es un permiso de Google. Los datos de Monitoreo compartidos pueden mostrar información de GA4 a un integrante sin acceso propio a esa propiedad: la app lo informa antes de compartirlos.

## 2. Sincronización

### Acceso e instantánea

- El dispositivo firma cada solicitud y el Worker verifica la membresía vigente; nunca confía en identidad, espacio o permiso que mande el cliente. Las rutas de administración quedan separadas de las de integrante (la colección `settings` solo la escribe el Propietario).
- La primera vez se recibe una instantánea paginada por colección (`GET /v1/sync/:collection`, páginas de 100 registros o 1 MiB). Después, solo los cambios desde el cursor. El cursor es la secuencia creciente de `sync_changes`, asignada por el Worker; nunca se ordena por el reloj de Windows.
- Cada lote se aplica y su cursor avanza en la misma transacción de SQLite, para resistir cierres sin perder ni duplicar cambios.
- Los reintentos con backoff y jitter ocurren solo dentro de una acción iniciada por la persona.
- Las eliminaciones y revocaciones llegan como marcas que permiten purgar lo que ya no está autorizado, sin revelar su contenido. Ante un cursor inválido, un cambio de esquema o una membresía revocada, se rehace la instantánea conservando aparte los borradores locales no enviados.
- Al cambiar de cuenta o de espacio, o al perder la membresía, se invalida la copia local de ese espacio.

### Escrituras y conflictos

- Solo los borradores personales se editan sin conexión. Compartir requiere conexión.
- Cada escritura (`PUT /v1/sync/:collection/:recordId`) lleva `expectedVersion` (control optimista) y un `operationId` estable. Si la versión cambió, el Worker responde `409 sync_conflict` con la versión actual y la app muestra el conflicto: nunca gana el último reloj en permisos, aprobaciones ni datos de negocio.
- El Worker registra el `operationId` con el hash de la solicitud y su resultado (`sync_operations`): un reintento idéntico devuelve el mismo resultado y uno con contenido distinto responde `409 operation_id_reused`.
- Esto no garantiza una sola ejecución en GTM. Si se pierde la respuesta tras un posible efecto externo, el resultado queda incierto, se consulta el estado real y no se repite a ciegas.
- Aprobación, publicación y rollback nunca se encolan sin conexión: exigen sesión, permiso «Puede publicar», un clic humano y la verificación y consumo único del registro de aprobación en el Worker (`SECURITY.md` §26). La excepción del SDK de tracking se mantiene con sus condiciones (`CLAUDE.md`).

### Experiencia

- Solo manual: «Actualizar del equipo» trae cambios y «Compartir cambios» envía los propios. Sin polling ni avisos en segundo plano. Compartir no publica en GTM.
- Estados visibles: sincronizado, sin conexión, pendiente, conflicto o error, con la hora de la última actualización y la opción de reintentar.
- Nunca se muestra una operación como terminada antes de la confirmación del Worker; los datos que pueden estar desactualizados y los borradores no enviados se distinguen.

## 3. Seguridad local y revocación

- Los datos viven en el perfil de Windows (`%LOCALAPPDATA%\GTM Tracking Agent`), no en la carpeta de instalación, separados por cuenta. Al cambiar de persona no se muestran datos de la anterior.
- SQLite y `better-sqlite3` no cifran la base. Las credenciales ya se guardan cifradas (AES-256-GCM, `safeStorage` para las claves del proceso principal). Cifrar la base completa (incluidos WAL, temporales, capturas y respaldos) queda por evaluar con un cifrado autenticado compatible con Windows; no se afirma cifrado sin verificarlo. `safeStorage` y DPAPI protegen claves, no la base, y no protegen frente a procesos de la misma cuenta de Windows.
- Ningún secreto del Worker, credencial ni API key aparece en el instalador, en los logs ni en los datos sincronizados.
- Revocación: el Worker rechaza las solicitudes nuevas de inmediato; los equipos purgan las copias afectadas al recibir el cambio o al reconectar. Un equipo sin conexión no recibe la revocación, así que la copia local se minimiza.

## 4. Copias, evolución y costo

- Lo sincronizado se recupera del Worker; los borradores no enviados se pierden si se pierde el equipo, y la app lo informa.
- Respaldo de la SQLite abierta con la Online Backup API o `VACUUM INTO`, nunca copiando solo el archivo principal sin el WAL. La D1 del espacio se recupera con D1 Time Travel (`ARCHITECTURE.md` 2.2).
- Los esquemas local y del espacio se versionan por separado. Las migraciones de D1 son solo aditivas y respetan la ventana de compatibilidad de una versión (`SECURITY.md` §28).
- Las cuotas y purgas solo tocan caché reconstruible, nunca datos únicos.
- Se mide tráfico, almacenamiento y uso de cuota de Cloudflare antes de dar la función por terminada.

## 5. QA en el equipo

El QA corre en el navegador del equipo que lo pide, con el environment `latest` en lectura, la versión creada justo antes de probar, la comprobación de que la versión contiene la entidad, la clasificación de fallos con límite de reintentos y la exclusión del SDK (`CLAUDE.md`, `ARCHITECTURE.md` 7). Su resultado se comparte como parte de los pendientes del espacio; un resultado vencido o incierto no se acepta.

## 6. Orden de implementación

1. Fijar la matriz de autoridad, visibilidad y retención de cada colección de `shared_documents`.
2. Almacén local de los datos compartidos en la SQLite de cada persona, con cursor por colección y migraciones versionadas.
3. «Actualizar del equipo»: instantánea, cambios paginados, revocación y resincronización completa, solo bajo demanda.
4. «Compartir cambios»: escrituras con `expectedVersion` y `operationId`, conflictos visibles y borradores locales conservados.
5. Chats compartidos con alcance explícito.
6. Integrar pendientes, contratos, alertas y catálogo compartidos con las pantallas existentes; aprobación y publicación siguen en línea y con registro humano.

## 7. Criterios de aceptación

- Dos personas en equipos distintos: invitación, revocación, cuentas de Google con permisos distintos, chats privados y compartidos, y cambio de cuenta sin fuga de datos.
- Pérdida de red antes, durante y después de compartir; reintentos duplicados y cortes de energía en cada paso; cursor inválido, cambio de permisos, revocación, resincronización completa y reloj incorrecto. Nunca se pierden borradores únicos ni se duplican cambios confirmados.
- Ediciones concurrentes producen un conflicto visible; un equipo desconectado no ejecuta acciones sensibles con estado viejo; al reconectar se purga lo revocado.
- Respaldo y restauración con WAL, actualización de esquema y restauración de la D1.
- Reintentos o respuestas perdidas tras un posible efecto en GTM no provocan una publicación repetida; la aprobación es de uso único y se verifica en el Worker.
- QA simple y cruzado en un contenedor de prueba, sin tocar recursos productivos.

## Fuentes

- SQLite, usos apropiados: https://www.sqlite.org/whentouse.html
- SQLite WAL: https://www.sqlite.org/wal.html
- SQLite Online Backup: https://www.sqlite.org/backup.html
- Microsoft DPAPI: https://learn.microsoft.com/en-us/windows/win32/api/dpapi/nf-dpapi-cryptprotectdata
- Electron safeStorage: https://www.electronjs.org/docs/latest/api/safe-storage
- RFC 9110, If-Match: https://www.rfc-editor.org/rfc/rfc9110.html#name-if-match
- Reintentos idempotentes: https://aws.amazon.com/builders-library/making-retries-safe-with-idempotent-APIs/
