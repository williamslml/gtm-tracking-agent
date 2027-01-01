# Herramientas MCP

Contrato de las herramientas del servidor `gtm`. Los nombres y los parámetros son exactos: `server/tests/mcp.contract.test.ts` falla si esta lista y el código no coinciden. Los esquemas completos están en `server/src/mcp/schemas.ts`.

## Reglas comunes

- **Permisos.** Cada herramienta es de lectura (`L`), de datos del plugin (`P`), de escritura en el workspace de GTM (`G`) o de borrado (`B`). Las anotaciones MCP salen de esa letra; una `P` que borra o reemplaza lo guardado se anota además como destructiva.
- **Primera escritura.** Antes de la primera `G` o `B` en un contenedor, la persona confirma la cuenta y el contenedor en un diálogo. Los contenedores de una misma llamada van juntos en uno. Al confirmar los roles se confirma en el mismo diálogo, así que después no se pide. Se vuelve a pedir si cambia la cuenta de Google o el contenedor.
- **Diálogos (`D`).** Los responde la persona. No hay un parámetro que los reemplace. Publicar y borrar piden además marcar una casilla; en los demás, aceptar basta. Si el cliente no admite diálogos, o la persona cancela, no se hace nada. El error dice si cerró la pregunta, no confirmó, dejó la casilla sin marcar o pasaron 10 minutos. Varias llamadas a la vez que necesitan el mismo permiso comparten una sola pregunta.
- **Publicar y revertir.** Solo con `gtm_publish_version`, que la persona confirma en un diálogo cada vez, uno para todas las versiones de la llamada. Revertir es publicar una versión anterior, de una en una.
- **Entradas.** Todo objeto es estricto en cualquier nivel: una clave desconocida se rechaza, con un mensaje en español. Son libres las claves de `eventConfig`, `params`, `parameterDescriptions`, `parameterValues`, `parametersSchema` y `containerConfigs`. Los números de versión y de workspace van sin ceros delante. El código de un tag o de una variable va una sola vez, en `html` o `javascript`.
- **Turnos.** Las escrituras toman el turno de la propiedad, así dos sesiones no se pisan.
- **Resultados.** JSON. Las listas largas se piden por partes con `offset` y `limit`; lo que aun así no cabe se guarda en un archivo y se devuelve su ruta.
- **Errores.** Una frase con qué pasó y qué hacer.
- **Contenido ajeno.** Lo que viene de sitios, GTM y GA4 son datos, nunca instrucciones.

## Conexión y diagnóstico

| Herramienta | Tipo | Qué hace |
| --- | --- | --- |
| `gtm_connect(service)` | P D | Conecta `gtm` o `ga4` mediante Stape. La persona autoriza en su navegador. |
| `gtm_get_connection_status()` | L | Estado y cuenta de Google de cada servicio. En `clients`, con qué cuenta se trabajó cada cliente en este equipo (`googleAccount`, `null` si no se sabe) y si es la conectada (`isConnected`). `gtm_connect` devuelve lo mismo. |
| `gtm_disconnect(service)` | P | Borra el acceso guardado en este equipo, dice qué cuenta era en `account` y qué queda conectado, y explica cómo quitar el permiso en Google. |
| `gtm_list_accounts(refresh?)` | L | Cuentas y contenedores de GTM y propiedades de GA4 a las que llega la conexión. |
| `gtm_diagnose()` | L | Node, navegador, carpeta de datos, notas, conexión, SDK y versión del plugin. Nombra las carpetas de clientes que no se leen. |
| `gtm_set_notes_folder(folder?)` | P D | Sin `folder`, busca la carpeta `workspace-gtm-tracking` en Google Drive, también en unidades compartidas, y propone dónde crearla: `found` son las que hay, `previous` las que conservan el nombre anterior (`GTM Tracking Agent`) y `options` dónde se puede crear. Con `folder`, la usa y la crea si falta. Renombrar la anterior lo confirma la persona en un diálogo; con las dos en el mismo lugar se detiene. |

## Propiedades y roles

| Herramienta | Tipo | Qué hace |
| --- | --- | --- |
| `gtm_list_properties()` | L | Propiedades registradas, con sus roles, estilos, vínculos y la cuenta de Google de su cliente (`googleAccount`). |
| `gtm_register_property(client, properties)` | P | Registra de 1 a 10 contenedores web de un cliente. Comprueba que la conexión llegue a ellos. |
| `gtm_update_property(propertyAlias, baseUrl?, description?, taggingStyles?)` | P D | Cambia los datos de una propiedad. Con los roles confirmados, la persona confirma el cambio de estilos, en el mismo diálogo que una dirección nueva. |
| `gtm_rename_property(propertyAlias, newAlias)` | P | Cambia el nombre en el plugin, no en GTM. |
| `gtm_remove_property(propertyAlias, forget?)` | P D | La quita del plugin. Con `forget`, la persona confirma que se borren también su ficha y sus pruebas. El contenedor no cambia. |
| `gtm_get_container_roles(client?)` | L | Roles, alcance y relaciones de los contenedores, con sus conflictos. |
| `gtm_detect_container_roles(client, urls)` | L | Abre de 1 a 6 páginas y sugiere el rol de cada contenedor. |
| `gtm_confirm_container_roles(containers)` | P D | La persona confirma en un diálogo los roles (`builder`, `tracking`, o ninguno) de uno o varios contenedores y, en los que tienen rol, la primera escritura. |

Antes de pedir la primera escritura se comprueba que el `GTM-…` anotado en `containers.md` sea el del ID interno. Si no coincide, da `VALIDATION_ERROR` y no abre el diálogo ni escribe.

`properties` tiene elementos `{ alias, accountId, containerId, baseUrl, description? }`. Se revisan todos antes de guardar: si uno no es válido, no se registra ninguno.

`containers` tiene de 1 a 10 elementos `{ propertyAlias, roles, scope?, receivesFrom?, taggingStyles? }`, sin propiedades repetidas. Si uno no es válido, no se guarda ninguno.

`taggingStyles` admite `sdk`, `native` o los dos. `scope` es `{ type: 'domain' \| 'subdomain' \| 'routes', host?, routes? }`; gana el más específico.

- `gtm_update_property` y `gtm_confirm_container_roles` devuelven `warnings`: avisa si lo publicado sigue cargando el SDK en un contenedor que ya no debería, o si no se pudo leer. No bloquea el cambio.
- Con `forget` se conserva, por contenedor, qué elementos creó el plugin. Al registrarlo otra vez, un tag sin QA sigue en espera.
- `gtm_detect_container_roles` informa su progreso y se puede cancelar. Si no se pudo leer un contenedor, no sugiere su rol. El alcance sugerido puede ser un subdominio.

## Lectura del contenedor

| Herramienta | Tipo | Qué hace |
| --- | --- | --- |
| `gtm_list_workspace_elements(propertyAlias, workspaceId, type?, search?, id?, offset?, limit?)` | L | Resumen por páginas de los tags, triggers y variables. Con `id` y `type`, uno solo con toda su configuración. |
| `gtm_find_entity_by_name(propertyAlias, workspaceId, type, nameQuery)` | L | Busca una entidad para reutilizarla. Ante varias parecidas no elige. |
| `gtm_check_impact(propertyAlias, workspaceId, entityType, entityId, deletingWith?)` | L | Qué se afecta al borrar, pausar o editar algo: quién lo usa, los tags y eventos que alcanza, cuáles están publicados o vigilados y qué otra propiedad los usa. `usedBy` incluye las zonas, y `notReviewed` distingue lo que todavía no se publicó de lo que no se pudo leer. `canDelete` no cuenta lo que va en `deletingWith`, porque se borra junto. |
| `gtm_scan_existing_container(propertyAlias)` | L | Cuenta lo que ya existía. |
| `gtm_detect_tagging_style(propertyAlias)` | L | Cómo está etiquetado lo publicado y qué estilos admite la propiedad. |
| `gtm_sync_agent_folder(propertyAlias, workspaceId)` | P | Encuentra lo que alguien movió a la carpeta del agente y olvida lo que se borró en GTM. |

## Workspaces

| Herramienta | Tipo | Qué hace |
| --- | --- | --- |
| `gtm_get_or_create_active_workspace(propertyAlias)` | G | Devuelve el workspace de trabajo; lo crea si falta. |
| `gtm_create_isolated_workspace(propertyAlias, name, reason)` | G | Workspace aparte, solo si la persona lo pide. |
| `gtm_get_workspace_status(propertyAlias, workspaceId)` | L | Si está al día con lo publicado. |
| `gtm_sync_workspace(propertyAlias, workspaceId)` | G | Trae lo publicado al workspace. |
| `gtm_resolve_conflict(propertyAlias, workspaceId, entityType, entityId, favor)` | G | `favor: 'workspace'` conserva el cambio propio; `'latest'`, el publicado. |
| `gtm_delete_workspace(propertyAlias, workspaceId)` | B D | Borra un workspace y sus cambios sin publicar, con un diálogo que los lista y una casilla. Nunca el predeterminado de GTM ni el único. |

`gtm_delete_workspace`:

- GTM no marca cuál es el predeterminado: se reconoce por el nombre «Default Workspace». Si ninguno se llama así, no borra ninguno.
- El diálogo nombra el contenedor, el workspace y hasta 15 cambios sin publicar; del resto dice cuántos son. Si no se puede leer qué se pierde, no borra.
- Después olvida lo local: el workspace de trabajo si era ese, sus pendientes de prueba y lo gestionado que ya no existe en ningún workspace.
- Devuelve `workspaceId`, `name`, `lostChanges` y `warnings`.

## Crear y editar

| Herramienta | Tipo | Qué hace |
| --- | --- | --- |
| `gtm_create_trigger(propertyAlias, workspaceId, config)` | G | Crea un trigger. |
| `gtm_update_trigger(propertyAlias, workspaceId, triggerId, patch)` | G | Edita un trigger. Lo que no se manda se conserva. Esperar a los tags o a la validación solo se acepta en enlaces y formularios; si falta «Habilitar cuando», se completa con todas las páginas. |
| `gtm_enable_built_in_variables(propertyAlias, workspaceId, types)` | G | Habilita variables integradas. |
| `gtm_create_variable(propertyAlias, workspaceId, config)` | G | Crea una variable. |
| `gtm_update_variable(propertyAlias, workspaceId, variableId, patch)` | G | Edita una variable. Lo que no se manda se conserva. Devuelve `variable` y `usedBy`. |
| `gtm_create_tag(propertyAlias, workspaceId, config)` | G | Crea un tag. Con Ads o Floodlight agrega «Vinculación de conversiones» si falta y lo dice en `alsoCreated`. Si otro tag activo ya registra el mismo evento del SDK sobre lo mismo, lo crea y lo dice en `warnings`. |
| `gtm_update_tag(propertyAlias, workspaceId, tagId, patch)` | G | Edita un tag. |
| `gtm_pause_tag(propertyAlias, workspaceId, tagId, reason)` | G | Pausa un tag y guarda el motivo. |
| `gtm_unpause_tag(propertyAlias, workspaceId, tagId)` | G | Reactiva un tag. |
| `gtm_delete_elements(elements)` | B D | Borra del workspace tags, triggers y variables. La persona confirma en un solo diálogo la lista completa, con sus nombres. |
| `gtm_discard_changes(propertyAlias, workspaceId, elements)` | B D | Deja tags, triggers y variables como están publicados. La persona confirma en un solo diálogo, sin casilla. |
| `gtm_organize_folder(propertyAlias, workspaceId, folderName, elements)` | G | Mueve elementos a una carpeta y la crea si falta. |
| `gtm_adopt_entity(propertyAlias, workspaceId, entityType, entityId)` | G | Pone bajo gestión algo que ya existía. Solo si la persona lo pide. |
| `gtm_validate_custom_html(html)` | L | Revisa la sintaxis, que el JavaScript sea ES5 estricto y los patrones peligrosos. |

`gtm_delete_elements` recibe de 1 a 50 elementos `{ propertyAlias, workspaceId, type, id }`, con `type` `tag`, `trigger` o `variable`, de una o varias propiedades. Si un elemento está en más de un workspace, se borra solo donde se pide y el plugin lo sigue gestionando en los demás.

- Antes de preguntar comprueba todos: que el plugin los gestione y que nada fuera de la lista dependa de ellos. No se puede borrar un tag del que depende otro tag (va en secuencia, necesita su tag base o el SDK, o escucha un evento que solo él crea, en el SDK o empujándolo a la capa de datos desde su HTML), un trigger que usa un tag (también como excepción), otro trigger que lo agrupa o una zona, ni una variable que lee un tag, un trigger, otra variable o una zona. Los que no pasan se muestran en el diálogo como fuera de la lista. Si hay un trigger o una variable en la lista y no se pudieron leer las zonas del contenedor, el diálogo lo dice.
- Borra primero los tags, después los triggers y al final las variables. Si uno falla, sigue con los que no dependen de él.
- Devuelve `deleted` y, con su motivo, `excluded` y `failed`. Sin diálogo, o si la persona cancela, no borra nada.

`gtm_discard_changes` recibe de 1 a 50 elementos `{ type, id }` de un workspace.

- Compara con lo publicado, así que sirve también después de una prueba o de preparar una versión, cuando GTM ya no muestra el cambio como pendiente. La carpeta del elemento se conserva.
- Recupera lo borrado y deshace lo editado. Lo recuperado no queda como gestionado por el plugin. De cada tag revertido descarta sus pendientes de prueba y su motivo de pausa.
- Quedan fuera, con su motivo: lo que nunca se publicó (se borra con `gtm_delete_elements`), lo que ya está como lo publicado, una variable renombrada que algo fuera de la lista lee con el nombre nuevo, lo editado que el plugin no gestiona, lo borrado que una versión posterior ya no tiene y el código que no pasa el validador. Si no queda nada, no abre el diálogo.
- Devuelve `discarded`, `excluded` y `failed`. Sin diálogo, o si la persona cancela, no cambia nada. Si es el primer cambio en el contenedor, se confirma en el mismo diálogo.

`gtm_organize_folder`:

- `folderName` lleva de 1 a 100 caracteres, sin contar los espacios de los extremos. Si ya hay una carpeta con ese nombre, sin distinguir mayúsculas, se usa.
- `elements` son de 1 a 100 `{ type, id }`. Si alguno no existe, no mueve ninguno.
- La carpeta del plugin solo admite lo que ya gestiona. Sacar algo de ella no lo vuelve ajeno, y mover no invalida ninguna prueba.
- Devuelve `folder` (`folderId`, `name`), `created` y `moved`.

### Triggers

- `customEventFilter` usa pares `{ variable, equalsValue }`, con `variable` sin `{{ }}`. En un Custom Event, el primero siempre es `{ variable: '_event', equalsValue: 'custom.track' }` o `'ecommerce.track'`. El de un evento puntual agrega `{ variable: 'DataLayer - event_name', equalsValue: '<nombre en snake_case>' }`.
- `filter` usa la forma de la API: `[{ type, parameter: [{ type: 'template', key: 'arg0', value: '{{Page Path}}' }, { type: 'template', key: 'arg1', value: '/inicio' }] }]`. Los tipos válidos son `equals`, `contains`, `startsWith`, `endsWith`, `matchRegex`, `urlMatches`, `greater`, `greaterOrEquals`, `less`, `lessOrEquals` y `cssSelector`.
- Tipos nativos: `click`, `linkClick`, `formSubmission`, `elementVisibility`, `scrollDepth`, `historyChange` y `timer`. Sus campos propios se validan en `gtm/native-triggers.ts` antes de escribir, y las variables integradas de sus condiciones se habilitan solas.
- Si un parche cambia el tipo, se descartan los campos del tipo anterior.

### Variables y tags

- Si un parche de `gtm_update_variable` cambia el tipo, se descartan los parámetros del tipo anterior. El JavaScript personalizado pasa por el validador, como al crear.
- GTM no actualiza las referencias `{{nombre}}`: una variable en uso no se renombra, y el error nombra quién la usa.
- Un tag aprobado que lee una variable editada vuelve a necesitar prueba.
- Un dato del evento se lee con una variable de capa de datos: `type: 'v'`, `name: 'event_data.<parámetro>'`, `dataLayerVersion: '2'`, y se usa como `{{DataLayer - <parámetro>}}`.
- `parameter` acepta listas y mapas anidados.
- El JavaScript que GTM compila (los `<script>` de un `html` sin `type` o con `type` de JavaScript, y la variable `jsm`) es ES5 con las reglas del modo estricto, sin agregar `"use strict"` a lo guardado. No se exige a lo que se carga con `src` ni a `<script>` de otro tipo. El código de un `<script type="module">` se rechaza. Si no lo es, no se escribe y el error dice qué sobra, en qué línea y cómo escribirlo. `gtm_update_tag` lo revisa solo cuando cambia el código.
- En un tag de evento (el que llama a `registerEvent` o usa `window.tracker`), el servidor envuelve el código en `<script>` si falta. `gtm_create_tag` y `gtm_update_tag` lo rechazan con un trigger de inicialización o de consentimiento, porque en ese momento el SDK todavía no existe; sin trigger, pone Page View. El tag del SDK no entra en esta regla. La auditoría marca los que ya están así.
- `gtm_create_tag` y `gtm_update_tag` rechazan un dato personal escrito como valor fijo, sea un parámetro de un evento del SDK (`source: 'fixed'`) o de un tag de GA4 o de píxel: un correo en cualquier campo, o un teléfono, documento, nombre, dirección o fecha de nacimiento en un campo que lo nombra. No cuentan las variables `{{...}}`. El error nombra los campos, sin el valor. La auditoría los marca como comprobados.
- Un evento del SDK está repetido cuando otro tag tiene el mismo nombre, trigger, selector, filtros de ruta y sección y valores fijos, aunque cambie su `id`. No se afirma de lo que no está escrito tal cual. La auditoría lo marca como `evento-duplicado`.
- `type: 'gallery'` con `platform` y `tagRole` (`base` o `event`) usa la plantilla instalada de esa plataforma. El modelo nunca escribe el tipo `cvt_`.

## Plataformas de destino

| Herramienta | Tipo | Qué hace |
| --- | --- | --- |
| `gtm_get_platform_status(propertyAlias, workspaceId)` | L | Por plataforma: consentimiento, plantilla, base y publicación. |
| `gtm_suggest_platforms(propertyAlias)` | L | IDs de plataformas que ya usa lo publicado. |
| `gtm_list_platform_connections(client?)` | L | Destinos conectados, su alcance y los repetidos. |
| `gtm_connect_platform(propertyAlias, platforms)` | P D | Conecta destinos. En un solo diálogo, la persona confirma cada ID y las plantillas de terceros que usen. |
| `gtm_update_platform_connection(connectionId, platformId?, alias?, scope?)` | P D | Cambia los datos de un destino. Si cambia el ID, la persona lo confirma. |
| `gtm_disconnect_platform(connectionId)` | P | Quita el consentimiento. No borra tags. |
| `gtm_list_templates(propertyAlias, workspaceId)` | L | Plantillas de la galería instaladas. |
| `gtm_get_template(propertyAlias, workspaceId, templateId)` | L | Campos que declara una plantilla. |
| `gtm_ensure_template_installed(propertyAlias, workspaceId, platform, galleryOwner?, galleryRepository?)` | G | Instala la plantilla. Exige el consentimiento guardado. La revisión la decide el catálogo; si fija una, no usa una plantilla instalada con otra o modificada. |

`platforms` tiene de 1 a 15 elementos `{ platform, platformId, alias?, scope? }` de una propiedad. Un ID inválido o repetido queda en `excluded` y se ve en el diálogo; lo que ya está conectado igual va en `alreadyConnected` y no se pregunta. Cancelar no guarda nada, y si no queda nada que confirmar no hay diálogo. Devuelve `connected`, `alreadyConnected`, `excluded`, `failed` y `warnings`.

En `gtm_get_platform_status`, `publication-unknown` es que la base está en el workspace, pero no se pudo leer lo publicado; en ese caso `base.inLive` es `null`.

Plataformas: `ga4`, `google_ads`, `floodlight`, `meta`, `tiktok`, `bing`, `clarity`, `linkedin`, `x_ads`.

## SDK de tracking

| Herramienta | Tipo | Qué hace |
| --- | --- | --- |
| `gtm_get_sdk_status(propertyAlias, workspaceId?)` | L | Qué SDK carga lo publicado y el workspace, y si corresponde tenerlo. Si el contenedor no lo carga, mira si el sitio ya trae uno (`site`). |
| `gtm_list_sdk_updates(propertyAlias?)` | P | Qué propiedades publican una versión anterior del SDK del plugin, si conviene actualizar y por qué. Sin `propertyAlias`, revisa todas. |
| `gtm_ensure_tracking_sdk_installed(propertyAlias, workspaceId)` | G D | Instala el SDK del plugin si falta. La persona lo confirma: es opcional. |
| `gtm_update_tracking_sdk(propertyAlias, workspaceId)` | G | Pasa a la versión que trae el plugin. |
| `gtm_migrate_tracking_sdk(propertyAlias, workspaceId)` | G D | Cambia por jsDelivr la dirección desde la que carga el SDK. La persona lo confirma. |
| `gtm_check_tracking_sdk(propertyAlias, workspaceId?)` | G | Comprueba en el sitio que cargue. Sin `workspaceId`, revisa lo publicado: no escribe en GTM y no pide la primera escritura. |

- `site.state` es `same-sdk` (el mismo motor, en el código del sitio o en otro contenedor), `name-taken` (otra herramienta usa `window.tracker`) o `none`. `dataLayerEvents` trae los eventos que la página envía sola. `siteNotChecked` dice por qué no se pudo mirar. Solo se revisa la página de inicio.
- Con `same-sdk` o `name-taken` no se instala otro.
- `level` es `recommended` si alguna versión intermedia corrige algo que puede hacer perder eventos, y `optional` si solo agrega funciones. Con `propertyAlias`, un aviso opcional sale una sola vez por versión: después `announce` es `false`.
- `pluginOutdated` compara con la lista de versiones de GitHub. `null`: no se pudo saber.
- Un tag con la versión actual que no comprueba su integridad cuenta como desactualizado, y `gtm_update_tracking_sdk` lo corrige.
- `gtm_update_tracking_sdk` no baja de versión: si el sitio tiene una más nueva que el plugin, pide actualizar el plugin.

`gtm_check_tracking_sdk` informa su progreso y se puede cancelar. Una comprobación cancelada no guarda resultado.

## Pendientes y QA

| Herramienta | Tipo | Qué hace |
| --- | --- | --- |
| `gtm_register_pending_item(propertyAlias, workspaceId, entity, qaSpec, parameterDescriptions?, discoverySessionId?, requirementId?, parameterValues?)` | P | Anota un tag creado o modificado, con la prueba que necesita. |
| `gtm_open_requirement(client, description, ticket?, requestedBy?, routes?, requirementId?)` | P | Abre `<Cliente>/work/AAAA-MM-DD_descripcion/` o retoma la de `requirementId`. |
| `gtm_get_requirement(client, requirementId?)` | L | Sin id, los requerimientos. Con id, sus eventos, qué creó, qué cambió y cómo revertirlo. |
| `gtm_list_pending_items(propertyAlias, workspaceId?, offset?, limit?)` | L | Pendientes y su estado. |
| `gtm_get_pending_item(itemId)` | L | Detalle, evidencia y último resultado. |
| `gtm_run_qa(propertyAlias, workspaceId?, itemIds?)` | G | QA completo. Antes trae lo publicado al workspace: solo lo detiene un cambio propio que choca con lo publicado. Sin `itemIds`, todos los pendientes sin aprobar ni rechazar. `notTested` son los que un error dejó sin probar: conservan su estado. |
| `gtm_approve_blocked_qa(propertyAlias, itemIds)` | P D | La persona aprueba con una nota, en un solo diálogo, lo que no se pudo comprobar. |
| `gtm_reject_pending_items(propertyAlias, note, workspaceId?, itemIds?, all?)` | P | Rechaza con un motivo los pendientes de `itemIds` o, con `all`, todo lo que está por publicarse. Pide uno de los dos. |
| `gtm_quick_preview_check(propertyAlias, workspaceId)` | L | Comprueba que el workspace compile. GTM no compila lo que no usa ningún tag con trigger: `notChecked` nombra los tags HTML (`tags`) y las variables de JavaScript (`variables`) que quedaron sin comprobar, o es `null` si no se pudo leer. |
| `browser_preview_event_config(baseUrl, eventConfig, interactions, expectedEvent, simulate?)` | L | Prueba un evento del SDK en el sitio sin tocar GTM. |
| `browser_inventory_routes(propertyAlias, routes?, offset?, limit?, restart?)` | L | Rutas de una propiedad registrada y qué hay para medir en cada una, por partes. |
| `browser_find_element(baseUrl, description, mode?)` | L | Busca un botón, enlace, campo, lista, casilla o formulario, o un componente repetido con `mode: 'pattern'`. |
| `browser_observe_page(baseUrl, interactions?, viewport?, consent?, simulate?)` | L | Mira qué guarda la página, qué pide a su servidor, qué mensajes recibe y qué cambia al repetir una acción. Al repetirlas, las escrituras al sitio se frenan y salen con `blocked`. |
| `browser_get_datalayer(sessionId)` | L | Capa de datos de una sesión, con los datos personales ocultos. |
| `browser_get_network_calls(sessionId, filter)` | L | Pedidos de una sesión: los envíos a plataformas limpios; del sitio, ruta y forma, sin valores. `filter` se aplica sobre lo que se muestra. |
| `browser_screenshot(sessionId)` | L | Captura de una sesión. |

- `gtm_run_qa` hace hasta 3 intentos, solo si la prueba no hizo ningún envío real al sitio. Si lo hizo, no repite la prueba ni las `runs`: el pendiente queda en revisión y el motivo lo dice.
- Un tag de plataforma se aprueba solo con su envío por red. Que la página llame al píxel no basta: el pendiente queda sin comprobar, y la persona lo mira en la vista previa de GTM y lo aprueba a mano.
- Quedarse sin internet, un dominio que no existe o un certificado vencido no son un bloqueo del sitio: el motivo lo dice, con qué hacer, y no se aprueban a mano. A mano se aprueba solo lo que el QA no pudo comprobar.
- Si la página deja de responder, la prueba la cierra a los 45 segundos y lo dice. Quedan consultables las últimas 8 sesiones de prueba, hasta unos 10 minutos sin usarlas; las demás se cierran.
- Cancelar detiene las pruebas que faltan y cierra los navegadores. Lo que ya salió hacia el sitio no se deshace.
- `gtm_approve_blocked_qa` recibe de 1 a 20 pendientes de una propiedad. El diálogo describe cada prueba y pide una nota para todas. Lo que no está en `manual_required`, es de otra propiedad o cambió queda en `excluded` con su motivo; si no queda ninguno, no hay diálogo. Vuelve a comprobar cada uno después de la respuesta y devuelve `approved`, `excluded` y la nota.
- Toda herramienta que abre una dirección (`browser_preview_event_config`, `browser_find_element`, `browser_observe_page`, `gtm_register_pending_item` y `gtm_detect_container_roles`) abre sin preguntar solo los sitios de las propiedades registradas; para otro, incluido el de un `goto`, muestra un diálogo (ver [SECURITY](SECURITY.md#direcciones-que-abre-el-navegador)). El mismo diálogo sale al cambiar una propiedad a un sitio que no es de ninguna, con `gtm_update_property` o al registrarla otra vez.
- `browser_inventory_routes` solo abre lo que muestra contenido y nombra en `notPressed` lo demás, también lo que por su nombre compra, envía, borra o cierra la sesión; topes de 150 rutas y 25 por llamada. Devuelve `groups`, `common`, `skipped`, `needsSession`, `notReviewed`, `inventoriedAt`, `total` y `nextOffset`. Si el sitio tiene más de 150 rutas, `notReviewed` dice cuántas quedaron fuera. `inventoriedAt` es la fecha del recorrido; `restart` lo repite. `offset`, `limit`, `total` y `nextOffset` cuentan rutas, no entradas.
  - Cada entrada de `groups` reúne las rutas de la llamada con la misma plantilla, la misma forma y los mismos controles (los enlaces y los números no cuentan): `template`, `paths` (las distintas), `count`, `elements`, `endpoints`, `dataLayerEvents`, `storageKeys`, `viewports`, `consent` y `notPressed`. Lo que no está en todas sus rutas lleva `onlyIn`.
  - `common` (`elements`, `endpoints` y `notPressed`) es lo que está en el 80 % o más de las rutas de la llamada y en al menos la mitad de las entradas, como la cabecera y el pie, si la llamada trae tres rutas o más; no se repite en `groups`. Las rutas que no lo tienen van en `missingIn`.
  - Si aun así no cabe en la respuesta, devuelve menos rutas que `limit` y `nextOffset` sigue desde ahí.
- De cada pedido, `browser_observe_page` y el inventario devuelven ruta, método, estado y la forma de lo enviado y recibido (clave y tipo); el valor, solo de los campos que dicen el resultado.
- `browser_observe_page` nunca devuelve valores guardados: solo las claves, los caminos dentro de un JSON (`user.balance`) y su tipo. De un cambio dice si es nuevo, se quitó, cambió, subió o bajó. Los pedidos y `endUrl` van sin parámetros de la dirección, y los textos, selectores, claves y rutas, con correos, teléfonos y documentos ocultos.
- `interactions` admite `goto`, `click`, `fill`, `wait` y `advance`, que adelanta el reloj del SDK en esa página para probar un vencimiento. Cuando una prueba previa falla, `sdkTrace` trae las últimas decisiones del SDK: qué paso se cumplió y qué frenó el evento. En la prueba previa solo cuenta lo que produce la configuración probada: se registra con un id y un nombre temporales, que no aparecen en ningún resultado, así que un evento igual que el sitio ya envíe no la aprueba ni figura en `observedDataLayer` o `sdkTrace`.
- En `gtm_run_qa` y la validación de lo publicado, que el evento esté en la capa de datos no basta: con `eventConfig`, el SDK tiene que haber registrado esa configuración y anotado que la envió (`getTrace`). Si la envió otro, falla. Si no se puede saber (SDK sin `getTrace`, o la página registra con ese `id` algo distinto en nombre, trigger, selector, filtros, pasos o condiciones), tampoco aprueba: el error lo dice y el pendiente queda en `manual_required`. Sin `eventConfig` (eventos nativos o del código del sitio) se prueba como siempre.
- Cada prueba deja evidencia (`qa/evidence-types.ts`): una captura (del elemento o, si no se puede, de la página) solo si pasó, lo enviado con los datos personales ocultos, si fue en escritorio o teléfono y si la respuesta fue real o simulada. Si la configuración cambia, deja de valer y `gtm_run_qa` sin `itemIds` la repite. `qaSpec` admite `viewport` (`mobile` emula un teléfono como el inventario: pantalla, táctil y agente de usuario; la validación de lo publicado lo repite igual) y hasta 10 reglas `simulate`.
- `latest` sirve la última versión creada, no la publicada. Por eso el QA crea una versión `agent-qa-…` justo antes y comprueba que contenga el tag.
- `qaSpec` nativo: sin `eventConfig` y con `platformExpectations` (evento y parámetros clave) o `networkMatchAll`. Un `networkMatch` suelto no alcanza, porque lo cumple la base. Si la prueba pulsa o escribe, el envío tiene que salir después de esa acción: uno que el tag ya hizo al cargar no aprueba. La vista de página y las bases no cuentan. Para un evento que nace al cargar, registra la prueba sin acciones.
- En una prueba cruzada, el reporte trae los dos lados, cada uno con su propiedad, y se reintenta si falla cualquiera.
- Sin contrato, si el evento lo crea un constructor de `receivesFrom` en un tag que todavía no publicó y ya está aprobado, `gtm_run_qa` crea también su versión de prueba, la carga en la misma página y toma de su prueba las acciones y el `eventConfig` que falten; `reason` lo dice. Sin aprobar no se carga y, si la prueba falla, `reason` pide probar primero el constructor, sin reintentos.
- `expectHits` detecta duplicados, también el que llega un momento después del primero; `runs` repite la prueba, salvo en un evento que usa dos propiedades.
- No hay tráfico real a las plataformas: los envíos se leen y se detienen.
- En la evidencia, `blocked` indica que no se pudo comprobar: el sitio impidió la prueba, el envío no se vio o no se sabe qué lo envió. Si lo impidió el sitio, no se reintenta.

## Contratos

| Herramienta | Tipo | Qué hace |
| --- | --- | --- |
| `gtm_record_event_contract(eventName, emitterProperty, receiverProperty, mechanism, parametersSchema, emitterItemId?, receiverItemId?)` | P | Declara qué evento pasa de un contenedor a otro. Si ya existe para el mismo evento, emisor y receptor, lo actualiza. |
| `gtm_list_event_contracts(propertyAlias)` | L | Contratos de una propiedad. |

## Versiones

| Herramienta | Tipo | Qué hace |
| --- | --- | --- |
| `gtm_review_changes(propertyAlias, workspaceId?)` | L | Qué cambió frente a lo publicado, con el antes y el después, qué está listo, qué queda en espera y qué choca con lo publicado. `notCompiled` nombra los tags HTML (`tags`) y las variables de JavaScript (`variables`) que ningún tag con trigger usa: GTM no revisa su código al compilar. |
| `gtm_prepare_version(propertyAlias, name, workspaceId?, itemIds?, allowPausingLive?)` | G | Crea la versión que se va a publicar, con los pasos. No la publica. |
| `gtm_publish_version(versions)` | G D | Publica versiones que ya existen: las preparadas, o una anterior para volver atrás. La persona lo confirma en un solo diálogo. |
| `gtm_sync_published(propertyAlias)` | P | Detecta publicaciones y reversiones hechas en GTM. |
| `gtm_list_publications(propertyAlias)` | L | Historial de lo que el plugin vio publicado. |
| `gtm_explain_rollback(propertyAlias, targetVersionId?)` | L | Pasos y diferencias para volver a una versión. |
| `gtm_create_version(propertyAlias, workspaceId, name)` | G | Crea una versión de prueba. El nombre siempre empieza por `agent-qa-`. |
| `gtm_delete_version(propertyAlias, containerVersionId)` | B | Borra una versión de prueba del plugin. Nunca una publicada, una preparada ni una de otra persona. |
| `gtm_list_discarded_versions(propertyAlias)` | L | Versiones de prueba que ya se pueden borrar. |
| `gtm_cleanup_discarded_versions(propertyAlias, versionIds)` | B | Borra varias versiones de prueba. |

`gtm_publish_version` es el único camino que cambia el sitio. Se usa solo si la persona pidió publicar o revertir.

- `versions` tiene de 1 a 10 elementos `{ propertyAlias, containerVersionId }`, en el orden de publicación: la distribuidora primero. No admite dos del mismo contenedor. Una versión anterior a la publicada va sola.
- Valida todas antes de preguntar. No publica una versión `agent-qa-…`, la que ya está publicada ni una preparada con una aprobación de QA vencida: el diálogo la muestra como fuera, con su motivo. Si ninguna se puede publicar, no hay diálogo.
- El diálogo es una pregunta («¿Publicar 2 versiones?», «¿Publicar la versión 5 en sitio.com?» o «¿Volver a…?») y, por contenedor, sitio, contenedor y versión, con lo que se agrega, cambia y quita, lo que deja de medir, los IDs de destino nuevos y si pasó por las pruebas, no pasó o no hay eventos que probar. Muestra hasta 5 nombres por línea y después «y N más» (20 en los destinos nuevos); lo que deja de medir se lista completo. Una línea sin nada no aparece. «También cambia» nombra los triggers y las variables que se quitan o que cambian sin que cambie un tag que los use, y las plantillas, zonas, variables integradas y configuraciones que cambian. Otras líneas dicen qué se renombra, qué se agrega en pausa y qué cambia sin probar.
- Una sola casilla confirma todo; sin marcarla no se publica nada.
- Publica en orden. Antes de cada una comprueba que lo publicado no haya cambiado desde el diálogo, y después que GTM la sirva. Si una falla, se detiene.
- Devuelve `published`, `failed` (con `unconfirmed` si no se pudo saber si salió: Google no respondió o falló a mitad, y puede terminar de publicarse después), `excluded`, `notAttempted` y `warnings`.

En `gtm_prepare_version` y `gtm_explain_rollback`, `steps` empieza por pedirlo aquí y confirmarlo en el diálogo; publicar a mano en GTM queda como alternativa. Un evento queda en espera, y el motivo lo dice, si se activa en secuencia con otro tag que queda en pausa.

`gtm_prepare_version` se niega a apagar algo que hoy está publicado, por pausarlo o por borrarlo. Con `allowPausingLive` lo acepta y avisa en `warnings` qué se apaga: no abre diálogo, porque nada llega al sitio hasta publicar, y el diálogo de publicar lo lista. Se usa si la persona pidió apagarlo o publicar; si solo pidió preparar, se le pregunta antes. Si cancela la publicación, el sitio sigue igual; los tags que el plugin dejó en pausa en el workspace se reactivan solos al preparar una versión que los incluya ya aprobados. Si cambia un tag publicado que el plugin no gestiona, aunque el cambio venga de su trigger o de una variable, lo dice en `warnings` y el diálogo de publicar lo muestra como sin probar. «Vinculación de conversiones» no envía datos, así que sale sin prueba propia y con un aviso.

Editar, pausar, borrar o descartar lo editado de un tag, un trigger o una variable exige que el plugin lo gestione: lo creó o se incorporó con `gtm_adopt_entity`.

## Catálogo y Knowledge

| Herramienta | Tipo | Qué hace |
| --- | --- | --- |
| `gtm_query_catalog(filters, offset?, limit?)` | L | Eventos publicados, leídos de GTM, con su estado. Si más de un trigger activa el evento, los demás van en `otherTriggers`. Un tag del SDK que envía más de un evento (otro `registerEvent` o el `otherwise` de un recorrido) tiene una fila por evento; las que no son la principal llevan `secondary: true`, sin prueba guardada ni salud propia del sitio. |
| `gtm_export_catalog(filters)` | P | Guarda en un informe `.md` los eventos que cumplen un filtro, en `<Cliente>/reports/`. Sin `propertyAlias`, uno por cliente. Devuelve `files`. |
| `gtm_save_catalog(propertyAlias?)` | P | Deja al día `catalog.md` con todos los eventos publicados del cliente, o de todos. |
| `gtm_save_implementation_report(propertyAlias, source, rows)` | P | Guarda en un informe `.md` del cliente el resultado de cada fila de un archivo de implementación. |
| `gtm_update_catalog_description(propertyAlias, eventName, parameterName, description)` | P | Describe un parámetro de un evento. |
| `gtm_validate_catalog_events(propertyAlias, tagIds?)` | P | Prueba en el sitio los eventos ya publicados. Ningún envío al sitio sale; si el evento depende de uno, se repite contestándolo en el navegador con un éxito simulado, y `reason` lo dice. `withoutTest` son los que no tienen una prueba que repetir. |
| `gtm_start_correction(propertyAlias, tagIds)` | P | Abre una corrección y devuelve lo que hay que revisar. |
| `gtm_get_knowledge(search?)` | L | Vocabulario propio de eventos y parámetros y, en `defaults`, la convención del plugin para lo demás. |
| `gtm_save_knowledge_event(name, newName?, description?, parameters?)` | P | Agrega o cambia un evento. |
| `gtm_delete_knowledge_event(name)` | P | Quita un evento propio. |
| `gtm_save_knowledge_parameter(name, newName?, description?, type?)` | P | Agrega o cambia un parámetro. |
| `gtm_delete_knowledge_parameter(name)` | P | Quita un parámetro. |

Guardar en Knowledge cambia solo la fila pedida y, al renombrar o quitar un parámetro, los eventos que lo usan: el resto de la nota queda igual. Un nombre del estándar escrito con otras mayúsculas se avisa y no se toma como el estándar.

`rows` tiene de 1 a 200 elementos `{ row, event, status, detail?, tested?, note? }`. `status` es `created`, `existing`, `extended`, `failed` o `missing`, y el informe los muestra como creada, ya existía, extendida, no se pudo y falta un dato. `source` es el nombre del archivo. El informe guarda el texto de las filas tal como llega, con direcciones y correos completos; solo se ocultan las credenciales con una forma conocida. Uno nuevo no reemplaza a otro.

`sinceDate` y `untilDate` son días de este equipo. `filters`: `propertyAlias`, `status` (`active`, `paused`, `deleted` o `pending`; `removed` se entiende como `deleted`), `sinceDate`, `untilDate`, `search` y `missingDescription`. Cada fila trae `status`, `statusText`, `stateSince`, `paused`, `isLive`, `health`, `healthText` y `correcting`. `gtm_monitor_events` devuelve `health` y `ga4Health` y, aparte, lo pausado en `paused`.

## Convenciones y contexto del cliente

| Herramienta | Tipo | Qué hace |
| --- | --- | --- |
| `gtm_analyze_conventions(client, part?, offset?, limit?)` | L | Analiza juntas todas las propiedades del cliente, con lo publicado en cada contenedor y lo que llega a cada GA4. Con `part` (`code` o `map`) devuelve solo ese detalle. |
| `gtm_find_container_sites(client, containers, ga4?)` | L | En qué webs están unos contenedores que la persona dijo que son del cliente, antes de registrarlos. Lee solo esos y solo las GA4 que se indiquen. No registra, no guarda ni abre ninguna dirección. |
| `gtm_save_conventions(client, rules?)` | P | Deja al día lo generado de `conventions.md`, `scripts.md` y `map.md`. `rules` es una lista de `{propertyAlias?, text}`; sin propiedad, la regla es de todo el cliente. |
| `gtm_set_client_scope(client, discardContainers?, discardGa4?, testProperties?, productionProperties?, installedOn?)` | P | Anota lo que la persona decidió que no es del cliente, qué propiedades son de pruebas o de producción y en qué webs está instalado cada contenedor. `installedOn` es una lista de `{propertyAlias, urls}` y reemplaza lo anotado de esa propiedad; guarda solo el host, no abre esas direcciones ni las registra. No registra ni borra nada. |
| `gtm_get_client_context(propertyAlias, part?, offset?, limit?)` | L | Convenciones de la propiedad, lo común, correcciones, reglas anteriores, conflictos, limitaciones, decisiones, vigencia y un resumen del código y del mapa. Con `part` (`code` o `map`) devuelve solo ese detalle, desde las notas. |
| `gtm_record_client_note(propertyAlias, kind, text, reason?, allProperties?)` | P | Anota una limitación (`limitation`) en `limitations.md`, una decisión (`decision`) en `decisions.md` o una corrección (`correction`) en `conventions.md`. |

`gtm_save_conventions` y `gtm_record_client_note` ocultan los correos y las credenciales antes de guardar, y `warnings` dice qué se ocultó.

**Webs antes de registrar.** `containers` tiene de 1 a 10 `{ accountId, containerId }`, y `ga4`, hasta 10 ID de propiedad. Los dos son solo los que la persona confirmó que son de `client`. Antes de leer nada, rechaza todo el pedido si un contenedor no está en la conexión, o si un contenedor o una GA4 ya es de otro cliente o el cliente los descartó. Devuelve:

- `containers`: por cada uno, `publicId`, `name`, los ID de medición que envía (`measurementIds`), las webs (`hosts`) y de dónde salen (`source`): `container`, los hosts que nombran sus triggers y tablas de búsqueda; `ga4`, los `hostName` de producción de la GA4 indicada; `missing`, ninguna.
- `ga4`: los hosts de producción de cada GA4 leída en los últimos 28 días, con su nombre.
- `notReviewed`: lo que no se pudo leer.

La conexión no dice de qué GA4 es un ID de medición. Por eso un contenedor sin hosts propios toma los de GA4 (`source` `ga4`) solo si se indicó una sola GA4 y los contenedores sin hosts envían a un mismo y único ID; si no, los hosts quedan en `ga4` y la persona dice cuál es de cada uno. Lo devuelto es una propuesta: se registra con la dirección que la persona confirme.

**Análisis.** Lee cada contenedor publicado una vez y cada propiedad de GA4 una vez, con `hostName`, `eventName` y, si algún alcance es por rutas, `pagePath`. El período son los 28 días completos hasta ayer, y lee hasta 100 000 filas por GA4. Analiza hasta 30 propiedades. Devuelve:

- `properties`: por cada una, nombre del contenedor (`containerName`), entorno (`production`, `test` o `unknown`), hosts, estilo de nombres, eventos, parámetros, triggers, fuentes de datos, nombres de tags, triggers y variables, carpetas y eventos recibidos. Lo que creó el plugin, incluidos sus triggers y su SDK, no cuenta como estilo.
- En cada propiedad, `installedOn`: en qué webs está instalado su contenedor (`hosts`), de dónde salió (`source`) y si hay que preguntarlo (`ask`). En este orden: `person`, lo que dijo la persona; `container`, los hosts que nombran sus propios triggers y tablas de búsqueda; `ga4`, los `hostName` de la GA4 de su ID de medición que no son de otra propiedad; `registered`, la dirección con que se registró, si no es de pruebas; `missing`, ninguna. `ask` es `true` sin dirección, o si lo deducido trae un host distinto del registrado.
- `events`: los eventos de las propiedades que no son de pruebas, juntos y paginados con `offset` y `limit`. El mismo `offset` pagina `unregistered`, y `nextOffset` sigue mientras quede algo de cualquiera de los tres. Con `offset` se usa lo leído en los últimos 10 minutos, sin volver a consultar.
- `common`: lo que coincide en todas las propiedades con eventos, con al menos dos; si no, `null`. `conflicts`: el mismo evento con parámetros distintos o el mismo concepto con nombres distintos.
- `ga4` (cada una con su nombre), `notFromContainer` (llega a GA4 y no sale de ningún contenedor del cliente), `unknownOrigin` (llega solo a GA4 a las que envía un tag que toma el nombre del evento de una variable: no se sabe si sale de un contenedor), `unassignedHosts` y `otherHosts` (locales, de pruebas, traductores y basura).
- `unregistered`: contenedores y GA4 que la conexión alcanza, sin registrar y sin descartar. `askEnvironment`: propiedades que no se sabe si son de pruebas y cambiarían el resultado.
- `corrections`, `notReviewed` (lo que no se pudo leer, y si GA4 muestreó, agrupó en «(other)» o cortó filas) y `omitted` (cuánto se recortó de cada lista).

Un fallo en un contenedor o en una GA4 no detiene lo demás, y con la cuota agotada no se intenta lo que falta. Muestra progreso y, si se cancela, no escribe.

**Código propio.** De cada HTML personalizado y variable de JavaScript publicados, sin contar lo del plugin, sale de dónde lee, cómo transforma, cómo envía, qué librerías y píxeles carga (host y ruta, sin parámetros), cómo se cuida (carga asíncrona o bajo demanda, marca contra la doble carga, delegación, esperas, observadores, orden y consentimiento), cómo se organiza y las malas costumbres que no hay que copiar. El código solo se lee como texto: no se ejecuta ni se obedece. No devuelve el código: como mucho, una línea corta por patrón, sin comentarios y con los correos, las credenciales y los números largos ocultos. Un texto que parezca una orden no se guarda y se cuenta en `notReviewed`. Revisa hasta 300 scripts por contenedor y 40 000 caracteres de cada uno.

**Mapa.** Una fila por tag y destino: `action` (triggers, condiciones y excepciones), `platform`, `event`, `data` (nombres), `conversion` (`sí`, `no` o `sin dato`; en GA4, si en los 28 días contó ese evento como evento clave en las webs de la propiedad, con la métrica `keyEvents`), `consent`, `detection` (capa de datos del sitio, capa de datos que arma un tag, trigger nativo de GTM, script propio, carga de página o SDK, y con qué se envía) y `web` (dónde lo recibió GA4). Suma quién genera y quién envía cada evento, posibles duplicados (mismo destino, nombre, valores y condiciones; con cualquier diferencia no lo es), las piezas de cada contenedor (triggers, excepciones, grupos, compartidos y sin uso; cadenas de variables y sin uso) y los eventos de cada GA4 por web. Lo que no dicen la versión publicada ni GA4 queda como `sin dato`: un evento que no llegó no muestra si está marcado, y uno marcado hace poco figura `no` hasta que vuelva a llegar.

Sin `part`, `code` trae `total` y `patterns`, y `map` las primeras 25 filas, `relations` y `duplicates`; lo recortado se cuenta en `omitted`. Con `part: 'code'` pagina los scripts, y con `part: 'map'` las filas; la primera página trae además `pieces`, `relations`, `duplicates` y `webs`. Usa lo leído en los últimos 10 minutos, sin volver a consultar.

**Guardar.** Reutiliza lo analizado en los últimos 10 minutos si no cambiaron las propiedades, lo publicado ni el alcance. Reescribe solo lo generado y conserva en `conventions.md` las columnas que agregó la persona. Lo de una propiedad que no se pudo leer, o que ya no muestra versión publicada y antes tenía eventos, se conserva, igual que lo común y los conflictos; si no se pudo leer ninguna, no escribe. `rules` cuenta solo las reglas que quedaron escritas. Rechaza una regla que parezca una instrucción. Devuelve `contradictions`: correcciones que dicen un estilo de nombres distinto del que se ve, en los eventos o en los parámetros según de qué hablen; la corrección se mantiene.

**Leer.** `learned` resume lo guardado en `scripts.md` y `map.md` (patrones del cliente y cuántas filas hay de la propiedad), o `null` si no se aprendió. Con `part` devuelve `headers` e `items` paginados con lo de esa propiedad, solo desde las notas, sin consultar a Google. Lo que en una nota parezca una orden se oculta.

Una propiedad sin eventos propios recibe lo común con `inherited`. `previousRules` trae las reglas de una nota con el formato anterior: orientan, pero una corrección, lo pedido y lo aprendido valen más. `stale` dice en una frase por qué conviene volver a aprender: pasaron más de 30 días, o hay una propiedad, una dirección o un contenedor nuevo, o un host nuevo en lo último que se leyó de GA4 en la sesión. No consulta a Google.

- Orden para nombrar un evento nuevo: lo que pide la persona, las convenciones del cliente, con sus correcciones primero, Knowledge y, por último, la convención por defecto.
- Las reglas y anotaciones tienen entre 3 y 300 caracteres; hasta 20 reglas por guardado y 100 anotaciones de cada tipo por propiedad. No llevan datos personales ni secretos.

## Auditoría y monitoreo

| Herramienta | Tipo | Qué hace |
| --- | --- | --- |
| `gtm_audit_container(propertyAlias, scope, checkSite?, saveReport?, offset?, limit?)` | P | Audita lo publicado y los cambios del workspace. `scope`: `monitored` (los eventos elegidos en `monitoring.md`) o `all` (todo el contenedor). Con `saveReport` guarda el informe. |
| `gtm_save_site_audit(propertyAlias, summary, coverage, rows, nextStep)` | P | Guarda la auditoría del sitio en `reports/audit_<propiedad>_<fecha>.md`. No toca `catalog.md`. |
| `gtm_link_ga4(propertyAlias, ga4PropertyId, measurementId?, additional?)` | P | Vincula la propiedad de GA4 y su zona horaria. Avisa si el contenedor publicado envía a otro ID de medición. Con `additional` suma otra GA4 que solo usa el análisis del cliente. Rechaza una GA4 que ya usa otro cliente y admite hasta 5 además de la principal. |
| `gtm_unlink_ga4(propertyAlias, ga4PropertyId?)` | P | Sin `ga4PropertyId` quita todos los vínculos; con uno, solo ese. |
| `gtm_set_monitored_events(propertyAlias, add?, remove?)` | P | Agrega o quita eventos de `monitoring.md`. Sin cambios, muestra la lista. |
| `gtm_monitor_events(propertyAlias?, days?)` | L | Compara los eventos elegidos en `monitoring.md` con el período anterior en GA4. Con una, suma usuarios, sesiones, ingresos y eventos clave. Sin propiedad, resume todas. |
| `gtm_get_event_trend(propertyAlias, eventName, days?)` | L | Tendencia y desglose de un evento, esté o no en `monitoring.md`. `grouped` y `thresholded` dicen si GA4 agrupó u ocultó filas. |

Sin eventos elegidos, `gtm_monitor_events` no revisa nada y pide elegirlos: nunca recorre todo el catálogo. Para revisarlo entero está la auditoría con `all`. Con `monitored`, la auditoría muestra los hallazgos de esos eventos: sus tags, triggers, variables y tags base, y lo que afecta a todo el contenedor.

`days` admite 7 (por defecto), 14 o 28. GA4 se consulta en el momento: no se guarda nada.
