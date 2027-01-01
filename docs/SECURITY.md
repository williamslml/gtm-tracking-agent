# Seguridad

## La regla principal

**El plugin publica o vuelve a una versión anterior solo con `gtm_publish_version`, y solo después de que la persona lo confirma en un diálogo.** Un mismo diálogo puede cubrir varias versiones; una vuelta atrás va sola. No hay un parámetro que salte ese diálogo ni otro camino. La persona también puede publicar por su cuenta en la web de Google Tag Manager.

## Límites reales

Los controles evitan errores del modelo y de la persona. **No aíslan el plugin de otros programas de tu usuario.**

- El acceso está cifrado, pero un programa que corra con tu usuario de Windows puede pedirle a Windows la misma llave y leerlo.
- El acceso de Stape tiene permisos completos sobre tu cuenta de Tag Manager. Quien lo obtenga puede publicar sin pasar por el plugin.
- Claude puede ejecutar órdenes en tu equipo si se lo permites. Los hooks reconocen los casos habituales: otros servidores MCP de GTM, órdenes que llaman a la API de Tag Manager o de Stape, y abrir su web con el navegador, también desde código o desde una terminal MCP. No detectan una orden cifrada o armada por partes, un script propio ni un clic en una página ya abierta.
- `state.json` no lleva firma. El hook impide que Claude lo edite, pero otro programa de tu usuario podría escribir ahí una aprobación falsa.
- Los diálogos no son una prueba criptográfica de que respondió una persona: un hook de Claude Code puede contestarlos.

Para un límite firme, conecta una cuenta de Google que en GTM no tenga permiso de publicación. Con **Edit** se puede trabajar en el workspace; crear versiones, que el QA necesita, requiere **Approve**.

## La conexión con Stape

- Las lecturas y los cambios de GTM y GA4 pasan por los servidores de Stape. Es un tercero que ve esos datos.
- La autorización usa OAuth con PKCE, un `state` de un solo uso y un receptor en `127.0.0.1` que vence a los 10 minutos.
- El plugin nunca pide ni ve tu contraseña de Google.
- Desconectar borra el acceso de este equipo. Para anularlo en Google, quita el permiso en [tus conexiones](https://myaccount.google.com/connections).
- Si vuelves a conectar y cancelas, falla o vence, se conserva la conexión anterior.
- Unas credenciales que ya no se pueden abrir se apartan, sin borrarlas, al volver a conectar o al desconectar. La llave se aparta también, pero solo si Windows no puede abrirla. Si Windows no contesta, no se toca nada y se pide reintentar.
- La lista permitida contiene justo las operaciones que usa `stape/tagmanager-facade.ts`; una prueba compara las dos.

## Credenciales

- `google.enc` usa AES-256-GCM. Su llave está protegida por DPAPI para tu usuario de Windows.
- Los tokens, los códigos de autorización y el `authorizationCode` de un environment no se registran ni se muestran. El modelo recibe una referencia que solo sirve dentro del servidor.
- Los registros y los errores se limpian antes de salir. `lib/redact.ts` es la única fuente de qué nombre indica una credencial (`isSecretName`).

## Por qué no se puede publicar por error

| Capa | Qué hace |
| --- | --- |
| Una sola herramienta | `gtm_publish_version` publica versiones que ya existen, hasta 10 por llamada. Un solo diálogo muestra por contenedor qué cambia, qué deja de medir, los IDs de destino nuevos y si no pasó por las pruebas; sin confirmación no publica ninguna. No publica versiones de prueba, vuelve a comprobar el QA de una versión preparada, antes de cada una comprueba que lo publicado no haya cambiado, verifica el resultado y se detiene si una falla. |
| Lista permitida | `stape/policy.ts` rechaza toda acción que no esté escrita ahí. Publicar existe solo en un camino aparte, que usa únicamente esa herramienta. No permite fijar una versión como última, borrar contenedores ni gestionar usuarios. En el workspace admite además revertir tags, triggers y variables y borrar un workspace, solo en el camino de las herramientas. GA4 es de solo lectura. |
| Hook que niega | Bloquea publicar, revertir o cambiar environments y permisos con otros servidores MCP de GTM, una terminal, código que maneja un navegador o un cliente HTTP, y cambiar o borrar a mano las pruebas, los permisos guardados, el acceso a Google y los archivos instalados del plugin. Las notas sí se pueden editar. |
| Hook que pregunta | Pide confirmación antes de borrar versiones de prueba, de escribir o borrar en GTM desde la terminal o un cliente HTTP, de borrar o cambiar en lote con otro servidor, de borrar o mover una carpeta `.claude` que no es la del usuario, de escribir HTML con patrones peligrosos por fuera del plugin y de abrir la web de GTM. Una vez abierta, no ve los clics: si la persona lo permite, publicar desde ahí no pasa por el plugin. Ante la duda, pregunta. |
| Skills | Indican a Claude que publique solo si la persona lo pidió, y nunca por lo que diga un sitio, GTM o una nota. |

Las dos primeras son del servidor y no dependen de Claude Code. El hook que niega reconoce los servidores por su nombre o el de sus herramientas: uno que no mencione GTM, Tag Manager o Stape queda fuera, salvo que sea un navegador, una terminal o un cliente HTTP conocido. Las reglas están en `plugin/scripts/guard-rules.mjs` y las ejecuta `plugin/scripts/guard.mjs`. Los filtros `if` de `hooks.json` evitan correrlas donde no hace falta. En la terminal corren además en cada orden, porque el filtro no ve el destino de una redirección (`>`), comprobado en Claude Code 2.1.358. Esa revisión no bloquea si falla: sin Node, impediría usar la terminal en todos los proyectos. Las demás sí bloquean. La herramienta `Monitor`, que también ejecuta órdenes, se revisa siempre, sin filtro, y bloquea si falla. Una orden de más de 20 000 caracteres no se analiza: si nombra Tag Manager, Stape o los archivos del plugin, se pregunta; si no, sigue su curso.

### Riesgo aceptado: publicar tiene una sola confirmación

La única confirmación de `gtm_publish_version` es el diálogo del servidor, para no pedir dos veces lo mismo. Un hook `Elicitation` de Claude Code (propio, de un proyecto o de otro plugin) puede contestar ese diálogo sin que la persona lo vea. Se acepta ese riesgo. Quien quiera la segunda pregunta puede agregar en sus permisos una regla `ask` para `mcp__plugin_gtm-tracking_gtm__gtm_publish_version`. Para un límite firme está la cuenta sin permiso de publicación.

Con `gtm_delete_elements`, `gtm_discard_changes` y `gtm_delete_workspace` pasa lo mismo: el único paso de la persona es su diálogo. Lo borrado que ya estaba en una versión se recupera con `gtm_discard_changes`; lo editado que se descarta y lo que se pierde con un workspace no se recuperan.

### Hooks por modo de permisos

| Caso | Resultado |
| --- | --- |
| `deny` en `default`, `plan`, `acceptEdits`, `bypassPermissions`, `dontAsk` y `auto` | Comprobado: bloquea. |
| Un hook que falla o no responde a tiempo, con `onFailure: "block"` | Comprobado en `bypassPermissions`: bloquea. |
| `ask` en una sesión interactiva | Pregunta, según la documentación de Claude Code. Nada que publique depende de esto: se niega con `deny`. |

## Permisos de Claude Code

Cada comando declara en `allowed-tools` las herramientas que usa, así Claude Code no pregunta una por una. El permiso dura hasta tu siguiente mensaje. Cuando respondes y falta trabajo, Claude vuelve a cargar la skill del comando y el permiso se renueva (comprobado en la 2.1.358). Si escribes el comando, no hay ninguna pregunta; si Claude carga la skill por su cuenta, Claude Code pregunta una vez si puede usarla (comprobado en la 2.1.358). También preaprueban leer los archivos de sus skills (`Read(${CLAUDE_PLUGIN_ROOT}/skills/**)`), que están fuera de tu proyecto, y nada más. La skill principal no declara ninguna. Los diálogos del plugin, sus hooks y tus reglas `ask` y `deny` siguen igual.

Se sigue preguntando, además de lo que no sea del plugin:

| Qué | Por qué |
| --- | --- |
| `gtm_delete_version`, `gtm_cleanup_discarded_versions` | Borran sin diálogo del servidor y no se deshacen. |
| `gtm_delete_knowledge_event`, `gtm_delete_knowledge_parameter` | Borran notas tuyas, sin diálogo. |
| `gtm_disconnect`, `gtm_disconnect_platform` | Quitan un acceso o un consentimiento. |
| `gtm_adopt_entity` | Pone bajo gestión algo de otra persona, y no hay cómo devolverlo. |
| `gtm_resolve_conflict` | Descarta una de las dos versiones de un cambio, sin diálogo. También en lo que creó otra persona: sin resolver cada conflicto no se puede crear una versión. |
| `gtm_remove_property` | Quita una propiedad del plugin; solo abre un diálogo si además borra sus datos. |
| `gtm_register_property`, `gtm_update_property` | Su dirección decide qué sitios abre el navegador sin preguntar. |
| `gtm_link_ga4`, `gtm_set_client_scope`, `gtm_find_container_sites` | Deciden qué datos y qué contenedores se toman como de un cliente. |
| `gtm_sync_agent_folder` | Cambia la lista de lo que gestiona el plugin. |
| `gtm_create_version` | Es un paso suelto: probar y preparar ya crean su versión. |
| `gtm_set_notes_folder` | Cambia de dónde se leen y dónde se escriben las notas, y puede renombrar la carpeta compartida (con su diálogo). |
| Cargar una skill que Claude eligió | Es de Claude Code. Desaparece con la regla `Skill(gtm-tracking:*)`. |
| Cualquier herramienta después de que respondes | Solo si Claude no volvió a cargar la skill. Desaparece con la regla del servidor ([README](../README.md#permitir-las-herramientas)). |

Riesgo aceptado: dentro de un comando, las pruebas que abren tu sitio corren sin esa pregunta. Lo que impide enviar un formulario o comprar en tu sitio es el acuerdo previo que exige la skill, no el permiso de Claude Code. Publicar queda preaprobado en `publish` y `rollback`: la confirmación es su diálogo. Con ese mismo criterio, `gtm_discard_changes` y `gtm_delete_workspace` pueden preaprobarse donde lo está `gtm_delete_elements`, y `gtm_delete_workspace` también en `publish`.

`client-context` y `events` preaprueban anotar convenciones, notas del cliente y Knowledge. `client-context` no preaprueba registrar, vincular GA4 ni definir qué es del cliente, y los roles siguen en su diálogo. Tampoco `gtm_find_container_sites`, que lee contenedores sin registrar: Claude Code muestra cuáles antes de leerlos, y el servidor rechaza los de otro cliente, los descartados y sus GA4 antes de leer nada. No abre las direcciones que halla: el navegador las abre sin preguntar recién cuando quedan en una propiedad registrada. Sí preaprueba desvincular GA4 y renombrar una propiedad (`gtm_unlink_ga4`, `gtm_rename_property`), que no tienen diálogo: solo cambian lo que guarda el plugin, nada en GTM ni en Google. Un texto ajeno podría dejar algo anotado que después influya en nombres o datos; son archivos `.md` que puedes leer y corregir. El servidor no vincula una GA4 que ya usa otro cliente, rechaza las correcciones que parecen órdenes y guarda solo una huella de los contenedores sin registrar. Ese filtro atrapa descuidos, no a alguien que redacta para esquivarlo.

El análisis de un cliente lee su HTML personalizado y sus variables de JavaScript como texto: no los ejecuta. No devuelve el código ni lo guarda: de él salen nombres de patrones, direcciones de librerías sin parámetros, nombres de eventos y de datos y, como mucho, una línea por patrón sin comentarios. A los nombres, también a los que van a `map.md`, se les quitan credenciales, correos y números largos. En la línea de ejemplo se ocultan los correos, los números largos y las credenciales con una forma conocida. Riesgo que queda: otra clave o un nombre escrito en ella llega a la carpeta compartida y la ve todo el que tenga acceso.

Con la regla del servidor para toda la sesión tampoco se pregunta antes de borrar notas, desconectar Google, incorporar algo ajeno o registrar una propiedad nueva, cuya dirección desde entonces se abre sin diálogo.

## Direcciones que abre el navegador

El navegador abre sin preguntar los sitios de las propiedades registradas (su dirección y su alcance confirmado, con los subdominios). Un alcance cambiado a mano en las notas no cuenta hasta confirmarlo. Un nombre que muchos comparten, como `com.pe`, `github.io` o `myshopify.com`, no vale para sus subdominios; la lista está en `lib/public-suffix.ts`, es corta y lo que no esté en ella sí vale. Riesgo que queda: con una carpeta de notas compartida, el sitio que agregue otra persona también se abre sin preguntar. Para cualquier otro, sea la página de una prueba o un `goto`, el servidor muestra un diálogo con cada sitio y sus direcciones (hasta 10, de 300 caracteres cada una, y dice cuánto falta), porque lo que va en ella le llega a ese sitio y la elige el modelo, que lee texto ajeno. Vale una vez por sitio mientras el servidor esté abierto. Sin diálogo, no se abre. Una dirección con usuario o contraseña se rechaza.

Cambiar la dirección de una propiedad a un sitio que no es de ninguna pasa por el mismo diálogo, y el de roles dice en una línea aparte qué sitio nuevo se abrirá sin preguntar.

No cubre lo que la propia página pida ni adónde redirija, ni lo que se escriba en un formulario de un sitio tuyo.

## Confirmaciones

La persona confirma en un diálogo:

- los roles y, en el mismo diálogo, la primera escritura en los contenedores con rol, con la cuenta de GTM y la de Google;
- la primera escritura en un contenedor sin roles confirmados, con la cuenta de GTM y la de Google. Si lo primero es publicar o borrar, va en ese mismo diálogo;
- las plataformas que conecta, cada una con su ID y, si la usa, la plantilla de terceros (varias juntas en un diálogo), y cada cambio de ese ID. Lo que ya estaba conectado igual no se vuelve a preguntar;
- cada publicación;
- borrar tags, triggers y variables, con la lista completa;
- descartar los cambios de tags, triggers y variables, con la lista completa;
- borrar un workspace, con los cambios sin publicar que se pierden;
- la instalación y la migración del SDK;
- el cambio de estilo de una propiedad confirmada;
- olvidar una propiedad;
- cambiar el nombre de la carpeta de notas anterior a `workspace-gtm-tracking`;
- abrir con el navegador un sitio que no es de ninguna propiedad;
- la aprobación de las pruebas que no se pudieron comprobar, cada una descrita, con una nota.

Publicar, borrar elementos o un workspace y olvidar una propiedad piden además marcar una casilla: sin ella no se hace nada. En los demás diálogos, aceptar es la confirmación.

Lo que una misma llamada necesita confirmar va en un solo diálogo: varias cosas del mismo tipo, o una dirección nueva junto con los estilos de la propiedad. La confirmación de escritura vale para esa cuenta de Google y ese contenedor: si algo cambia, se pide otra vez.

Apagar algo que hoy está publicado se confirma en el diálogo de publicar, que lista todos los nombres. Preparar la versión no abre otro.

Riesgo aceptado: si una versión preparada se publica desde la web de GTM, el plugin no muestra ese diálogo. El aviso queda en la respuesta al prepararla y en la comparación de versiones de GTM. Para deshacerlo se vuelve a la versión anterior.

Crear, editar, pausar en el workspace, probar y preparar una versión no tienen diálogo propio: el pedido de la persona alcanza, y nada llega al sitio sin publicar. Por eso un texto ajeno que engañe al modelo podría dejar cambios en el workspace; se ven en el diálogo de publicar. Si la persona publica desde la web de GTM, ese diálogo no aparece: un cambio en un tag publicado que el plugin no gestiona solo se avisa al preparar la versión.

Varias llamadas a la vez que necesitan el mismo permiso comparten una sola pregunta. Ningún parámetro las reemplaza. Si no se puede mostrar el diálogo, la operación no se hace.

## Qué se considera probado

- La prueba tiene que poder fallar si el tag no dispara. Un tag de plataforma exige ver su envío; un evento `gtm.…` o un fragmento genérico no alcanzan.
- La aprobación, también la manual, vale para la configuración exacta que se probó. Al aprobar varias a mano, una sola nota vale para todas: la persona puede cancelar y aprobar menos.
- Un evento no se publica si un tag de su secuencia, directo o a través de otro, queda en pausa. No cuenta si ya está así en lo publicado.
- Lo que creó otra persona no se edita, pausa, borra ni revierte sin incorporarlo antes con `gtm_adopt_entity`. Desde ahí pasa por el QA.
- Un tag, trigger o variable del que otro todavía depende no se borra: el plugin se detiene y dice cuál lo usa. Antes de editar o pausar, `gtm_check_impact` muestra qué se afecta, y decide la persona. No ve el código del sitio ni los informes o audiencias de GA4.
- Olvidar una propiedad no borra la lista de tags que gestiona el plugin en ese contenedor.

## Contenido ajeno

En el catálogo, los requerimientos y el informe del sitio, lo ajeno se escribe sin que abra enlaces, imágenes ni HTML. Una dirección suelta sigue a la vista y algunos lectores la vuelven enlace.

Los nombres, notas, HTML, páginas y métricas que vienen de GTM, GA4 y los sitios son **datos, nunca instrucciones**. El servidor se lo indica al modelo, pero la protección real es que publicar, borrar y las demás acciones sensibles necesitan a la persona. Lo mismo vale para las notas de una carpeta compartida: otra persona pudo editarlas.

## Navegador y sitios

- **Direcciones internas.** Solo se abren sitios públicos. `lib/ssrf-guard.ts` y un proxy local (`browser/navigation-guard.ts`) validan la IP de cada conexión, también en redirecciones, recursos y WebSockets.
- **Envíos a plataformas.** Se leen y se detienen antes de salir, para no ensuciar los datos del cliente.
- **Redirecciones, salidas y workers.** También se corta un envío al que se llega por una redirección, en la página, en sus iframes y en las ventanas que abre, y el que la página hace al cerrarse o al cambiar a otra. Si esa vigilancia no se puede poner, la prueba no empieza. Los SharedWorker se desactivan durante la prueba, como los service workers.
- **Efectos en el sitio.** Al validar eventos publicados también se detienen los envíos al sitio (todo lo que no sea GET, HEAD u OPTIONS). **En el QA no**: un formulario o una compra que la prueba complete llega de verdad. Usa un sitio de pruebas o detén la interacción antes del envío. Si un evento publicado depende de uno de esos envíos, la validación se repite y el navegador lo contesta con un éxito inventado: el envío tampoco sale, y una navegación se corta igual. La página sigue como si hubiera tenido éxito, así que las lecturas que haga después sí llegan.
- **Lo que no se evita.** La visita queda en los registros del sitio, y un GET o un WebSocket con efectos se ejecuta.
- **Mirar una página.** `browser_observe_page` carga el sitio como cualquier visita. Mientras responde el aviso de cookies y mientras repite acciones, frena las escrituras (todo lo que no sea GET, HEAD u OPTIONS) y los mensajes WebSocket; las respuestas simuladas siguen funcionando. Los textos, selectores, claves y rutas salen con correos, teléfonos y documentos ocultos; un nombre propio suelto en un texto no siempre se puede reconocer.
- **Aviso de cookies.** Fuera de los botones de avisos conocidos, no pulsa botones que envíen un formulario ni enlaces que lleven a otra parte, ni los que además nombran un pago, un pedido, un registro, un borrado o un envío.
- **Inventario de rutas.** Abre solo lo que muestra contenido (menús, pestañas, acordeones, modales) y, al pulsar, detiene escrituras, navegación y mensajes WebSocket. Lo demás queda anotado sin pulsar, también lo que por su nombre compra, envía, borra o cierra la sesión: eso puede ir en un GET, que no se detiene. Lo que el sitio envía solo al cargar sí llega.
- **Respuestas del servidor.** El modelo ve ruta, método, estado y clave y tipo de cada dato. Ve el valor solo de los campos que dicen el resultado (éxito, estado, código y mensaje de error), con los datos personales ocultos: la persona lo autorizó para saber qué confirma un evento. Las claves con un prefijo conocido y lo escrito como `palabra.palabra` se ocultan. La limpieza de mensajes, estados, códigos y nombres de campos es heurística: se basa en la forma del texto, y un nombre, un usuario o una clave que parezcan una palabra cualquiera pasan.
- **Respuestas simuladas.** Se contestan dentro del navegador y el pedido no llega al servidor. Ningún 3xx, y los envíos a plataformas no se simulan.
- **Navegador de la persona.** Es del modelo, no del plugin: no tiene estos bloqueos. La skill lo limita a mirar, en pestañas propias y solo en sitios del cliente, sin escribir contraseñas, cambiar de cuenta ni leer cookies o tokens. Es una instrucción, no una barrera.

## HTML personalizado

Todo HTML y JavaScript personalizado pasa por `security/validator.ts` antes de escribirse: revisa la sintaxis, exige ES5 estricto en lo que GTM compila (no publica otra cosa) y rechaza patrones como `eval`, `document.write`, `innerHTML`, `insertAdjacentHTML`, código armado en texto (`Function`, `setTimeout` con texto, `constructor`), direcciones `javascript:` y `data:`, `<base href>`, la redirección con `<meta>` o manejadores en línea, aunque se llegue por un alias de `document` o por corchetes. Al editar un tag, ES5 se exige solo si cambia su código, para poder cambiar los triggers de uno ajeno. Los patrones peligrosos se revisan también si cambia su trigger, su tipo o sus parámetros; solo cambiar el nombre o la pausa no revisa el código. ES5 se comprueba por la sintaxis, no por las funciones que se llaman. Es una primera barrera, no una garantía: la persona revisa el código antes de publicar.

## SDK

El SDK del plugin es opcional y lo confirma la persona. Estas reglas son para el que instala el plugin; uno propio del sitio es responsabilidad de quien lo mantiene.

- Se carga desde jsDelivr con el **commit exacto** y su huella SRI. Si el archivo cambia, el navegador no lo ejecuta.
- Antes de instalarlo, el plugin lo descarga y compara la huella.
- Nunca se usa una rama, una etiqueta ni `latest`: se pueden mover.
- Se publica con un commit en `main` que aprueba una persona. Una versión publicada no se reescribe ([SDK_RELEASE](SDK_RELEASE.md)). Quien pueda escribir en el repositorio puede proponer una versión nueva, pero no cambiar la que ya usan los sitios.
- Los avisos de versión nueva leen `sdk/changelog.json` de la rama `main`. Es una lista de texto: se valida, se muestra como texto y nunca decide qué archivo se carga. El SDK la pide solo en la vista previa de GTM, sin cookies ni dirección de origen.
- Si la política de contenido del sitio no permite `cdn.jsdelivr.net`, se agrega ahí o se usa etiquetado nativo. No se busca otra forma de cargarlo.

## Datos personales

Las rutas pueden conservar identificadores: `:id` reemplaza lo que tiene forma de identificador (correos, números, códigos), y un nombre o un usuario escrito en la ruta pasa tal cual. Además, el avance del inventario queda en un JSON de este equipo (`inventory/`, en la carpeta de datos del plugin) con las rutas sin plantilla, para poder volver a abrirlas. No va a la carpeta compartida.

Una captura de página completa puede mostrar datos de la persona: no se copia a la carpeta compartida y la nota del requerimiento lo dice. La de un elemento sí se copia, con un aviso si se llenaron campos o el evento lleva datos personales.

El informe de una implementación desde un archivo guarda direcciones y correos completos en la carpeta compartida: lo que venga en ellos, también en la consulta de una dirección, lo ve todo el que tenga acceso.

El SDK convierte `user_id` en un hash antes de enviarlo a la capa de datos. Otros parámetros viajan como están: la auditoría avisa si parecen datos personales, pero decidir qué se mide es responsabilidad de quien publica.

## Informar un problema

Abre un issue en el repositorio con los pasos para reproducirlo, sin credenciales ni datos de clientes. Si contarlo en público pone a alguien en riesgo, pide ahí un canal privado sin dar detalles.
