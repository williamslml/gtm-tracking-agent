# Arquitectura

Un plugin de Claude Code con un servidor MCP local. Claude conversa y decide qué hacer; el servidor aplica las reglas. Lo que importa se comprueba en el servidor, nunca solo en las instrucciones al modelo.

## 1. Piezas

```text
Claude Code
  ├─ skills y hooks (plugin/)
  └─ servidor MCP «gtm» (stdio, plugin/server/)
       ├─ Stape ── Google Tag Manager y GA4
       ├─ navegador (Playwright con Edge o Chrome) ── el sitio
       └─ archivos: datos locales y notas .md
```

| Carpeta | Contenido |
| --- | --- |
| `.claude-plugin/` | Marketplace. |
| `plugin/` | Lo único que se instala: manifiesto, hooks, skills y el servidor empaquetado en `plugin/server/`. |
| `server/` | Código del servidor en TypeScript y sus pruebas. |
| `sdk/` | SDK de tracking que corre en los sitios ([README](../sdk/README.md)). |
| `scripts/` | Empaquetado, referencias generadas, evals y comprobaciones. |

`plugin/server/` se versiona porque Claude Code instala desde el repositorio, sin compilar.

Dentro de `server/src`:

| Carpeta | Responsabilidad |
| --- | --- |
| `mcp/` | Registro de herramientas (`register/`), funciones (`tools/`), esquemas y diálogos. |
| `stape/` | Conexión, lista permitida y transporte. |
| `gtm/` | Cliente de GTM, propiedades, roles, plataformas, SDK y pendientes. |
| `browser/`, `tracking/`, `qa/` | Navegador, lectura de envíos y ciclo de QA. |
| `approval/`, `catalog/`, `audit/`, `ga4/` | Versiones, catálogo, auditoría y monitoreo. |
| `requirements/`, `diagnosis/` | Carpeta de cada pedido y revisión del equipo. |
| `security/`, `lib/`, `store/`, `config/` | Validador de HTML, utilidades, archivos y versiones del plugin y del SDK. |

**Por qué sin base de datos.** Lo publicado se lee de GTM y las métricas de GA4, así no hay una copia que quede vieja. Lo que el equipo comparte son notas de texto que una persona puede leer y corregir; lo de cada persona queda en su equipo.

El contrato de las herramientas está en [API.md](API.md) y lo que se guarda, en [DATA.md](DATA.md).

`index.ts` arranca el servidor.

## 2. Cómo se ejecuta una herramienta

Todas pasan por `mcp/tool.ts`, que resuelve lo común: anotaciones según el tipo de acceso, confirmación de la primera escritura en cada contenedor (los de una misma llamada, en un solo diálogo; el de roles ya la cubre), turno de la propiedad, progreso, cancelación, ocultamiento de secretos y errores breves. Una respuesta de más de 60.000 caracteres se guarda en un archivo.

Los diálogos (`mcp/ask.ts`) los responde la persona. Si el cliente no los admite, no se hace nada.

El plugin trabaja de corrido: la persona pide una vez y recibe el resultado. Su pedido autoriza lo que se puede deshacer (leer, probar, crear, editar, pausar en el workspace y preparar versiones), porque nada llega al sitio sin publicar. Cuándo se pregunta lo dice [la skill común](../plugin/skills/tracking/SKILL.md#cuándo-preguntar), y qué abre un diálogo, [SECURITY.md](SECURITY.md#confirmaciones). Las confirmaciones del mismo tipo se juntan cuando la herramienta recibe una lista: publicar, borrar, confirmar roles, aprobar pruebas bloqueadas y conectar plataformas.

Son nueve comandos. Probar no es uno: lo hacen `manage`, `fix` y `publish` con lo pendiente, y `health` con lo publicado. Así quien pide un cambio lo recibe ya probado.

| Decisión | Porqué |
| --- | --- |
| A la web de GTM solo hace falta entrar para administrar: permisos, invitaciones, cuentas, contenedores y environments. | La idea del plugin es pedir con palabras y no manejar GTM. Lo de administrar decide quién entra y qué versión recibe cada sitio, y queda en manos de una persona. |
| Solo se pregunta lo que no se puede deducir del mensaje, del sitio, de GTM o de lo guardado, en un solo mensaje, y lo respondido se guarda. | Cada pregunta de más detiene un trabajo que debía salir de corrido. |
| No se quita una herramienta, comando, guía o función sin mostrar antes la lista y tener el sí de la persona. | Algo que parece sin uso puede ser parte de cómo trabaja. |
| Toda herramienta está nombrada en alguna skill, con cuándo usarla. | Una herramienta que ninguna skill nombra no se usa y solo ocupa contexto. |
| Al medir sin decir rutas ni elemento se pregunta una vez: las rutas o «descubre tú». | Sin alcance se puede recorrer mucho más de lo que hacía falta, y con esa respuesta ya no hay que volver a preguntar. |

## 3. Conexión

GTM y GA4 se usan mediante los servidores MCP de Stape, con OAuth y PKCE. La autorización vuelve a un receptor temporal en `127.0.0.1`. Es una sola cuenta de Google por persona para los dos servicios.

Cada llamada pasa por `stape/gateway.ts`, que aplica la lista permitida de `stape/policy.ts`. Ante un límite de cuota se reintentan solo las lecturas y las escrituras que se pueden repetir sin duplicar: hasta 5 veces y 60 segundos en total. Crear, borrar y crear versiones nunca se reintentan solos.

## 4. Workspaces

**Se trabaja en un workspace acumulado por propiedad.** `create_version` empaqueta todo lo que tiene el workspace, así que uno por tag multiplicaría las versiones y los conflictos. El aislado existe solo si la persona lo pide.

Crear una versión consume el workspace y GTM deja otro por defecto. El plugin sigue en el nuevo y mueve ahí los pendientes.

Antes de preparar una versión se sincroniza. Un conflicto detiene el proceso: `workspace` conserva el cambio propio y `latest` toma el publicado.

**Editar y deshacer sin entrar a GTM.** Cuatro herramientas cubren lo que antes pedía la web:

| Herramienta | Qué hace | Confirmación |
| --- | --- | --- |
| `gtm_update_variable` | Edita una variable, conserva lo que no se manda y devuelve quién la usa (`usedBy`). | La del primer cambio en el contenedor. |
| `gtm_discard_changes` | Deja hasta 50 tags, triggers o variables como están publicados. Lo nuevo que nunca se publicó no entra: se borra con `gtm_delete_elements`. | Un diálogo con la lista, sin casilla. |
| `gtm_delete_workspace` | Borra un workspace. Nunca el predeterminado de GTM. | Un diálogo con casilla que lista los cambios que se pierden. |
| `gtm_organize_folder` | Mueve hasta 100 elementos a una carpeta y la crea si falta. | La del primer cambio en el contenedor. |

Descartar y borrar un workspace piden diálogo porque lo que estaba sin publicar no se recupera.

Lo que crea el plugin se reconoce por su ID y por la carpeta «GTM Tracking Agent» del contenedor, no por el nombre. Lo ajeno no se modifica salvo que la persona pida adoptarlo.

## 5. Roles y alcance

Un sitio puede tener varios contenedores. Cada propiedad tiene uno de estos roles, los dos o ninguno:

- **Constructor** (`builder`): genera los eventos en la capa de datos.
- **Distribuidor** (`tracking`): recibe esos eventos y los envía a las plataformas.
- Sin roles: el plugin no la gestiona.

El alcance es por dominio, subdominio o rutas, y gana el más específico. Solo puede haber un constructor por ruta, porque dos generarían cada evento dos veces.

`gtm_detect_container_roles` solo sugiere: los roles los confirma la persona. Si alguien los cambia a mano en las notas, se vuelve a pedir la confirmación.

Enviar el mismo evento a destinos distintos no es duplicar. Solo se avisa cuando el mismo ID de destino lo recibe dos veces.

## 6. Estilos de etiquetado

| Estilo | Cómo funciona |
| --- | --- |
| `sdk` | Un tag HTML registra el evento con `window.tracker.registerEvent`. El SDK lo envía a la capa de datos y otro tag lo manda a la plataforma. |
| `native` | Un trigger de GTM dispara directamente el tag de la plataforma. |

Cada propiedad admite uno o los dos, y se elige por evento. El SDK solo se instala en constructores confirmados que admiten `sdk`. En una propiedad solo nativa no se instala el SDK ni se crean eventos con HTML personalizado.

Los eventos del SDK llegan siempre como `custom.track` o `ecommerce.track`, con el nombre en `event_name`. Por eso el trigger y el QA comparan los dos valores: el tipo solo coincidiría con cualquier otro evento.

**El SDK del plugin es opcional.** La persona elige entre lo que ya tiene, el del plugin o ninguno:

| Lo que tiene | Cómo se mide |
| --- | --- |
| El mismo SDK, en su código o en un tag de GTM, desde cualquier dirección | Estilo `sdk`, sin instalar ni migrar nada |
| Otro SDK que envía eventos a la capa de datos | Estilo `native`: un trigger `CUSTOM_EVENT` con el nombre que ya envía |
| Ninguno | El SDK del plugin o tags nativos, según elija |

Cuál usa la persona se pregunta en el alta, o cuando un evento lo necesita y no está anotado.

El plugin no escribe un tag que cargue un SDK ajeno ni modifica el código del sitio. Por eso la regla de jsDelivr y SRI vale solo para el SDK que instala él.

El tag del SDK va en el workspace normal y pasa por la misma revisión que cualquier cambio. Antes de publicarse, `gtm_check_tracking_sdk` comprueba en el sitio que cargue con la versión y la integridad esperadas, una sola vez.

El SDK llega después de GTM, así que hay un intervalo en que la página ya responde y el SDK todavía no escucha. El tag de instalación anota hasta 20 clics y envíos de formulario de ese intervalo y el SDK los mide al llegar, con la ruta en la que ocurrieron y si tienen menos de 30 segundos. Lo anterior a la carga de GTM no se recupera.

## 7. Plataformas

GA4, Google Ads, Floodlight, Meta, TikTok, Bing, Clarity, LinkedIn y X. Se usa una base por destino.

Donde GTM no trae tag propio, se instala la plantilla oficial de la galería. No escribimos plantillas. Instalarla acepta código de terceros (`acknowledgePermissions`), así que exige el consentimiento de la persona guardado en `state.json`; el modelo no puede suplirlo con un parámetro. Quitar el consentimiento no borra nada en GTM.

**Excepción: la base de TikTok usa `luratic/TikTok`.** La plantilla oficial solo cubre eventos. Está fijada por `sha` a una revisión que solo carga el script de TikTok y cuyo permiso se limita a `analytics.tiktok.com`. Actualizarla exige revisar el código de la revisión nueva. No se agregan otras plantillas de terceros sin una decisión explícita.

## 8. QA

Cada tag creado o modificado se registra como pendiente con su prueba. `gtm_run_qa`:

1. Crea una versión `agent-qa-…` desde el workspace.
2. Lee el environment `latest` del contenedor.
3. Comprueba que la versión servida contenga el tag.
4. Abre el sitio, agrega la vista previa a la petición de `gtm.js` y reproduce las interacciones.
5. Compara la capa de datos y los envíos con lo esperado.

Por qué así:

- **`latest`, en solo lectura.** Crear o reautorizar un environment requiere permiso de publicación, y el plugin no lo usa.
- **La versión se crea justo antes.** `latest` sirve la última versión _creada_, no la publicada.
- **`assertEntityPresentInVersion`.** Si la versión no contiene el cambio, la capa de datos sale vacía y parece un fallo del tag. Se comprueba por ID antes de abrir el navegador.
- **Nunca se elige un environment por su nombre.** Es solo un texto y puede no coincidir con el workspace que sirve.
- **La vista previa va en la petición de `gtm.js`**, no en la dirección de la página, porque una SPA puede perder esos parámetros. Solo la recibe el contenedor que se prueba. Si la página no lo carga desde `www.googletagmanager.com`, corrió lo publicado: la prueba no pasa y queda para revisión manual.
- **Que una versión compile no prueba nada.** GTM no revisa el código de lo que ningún tag con trigger usa; `gtm_review_changes` lo nombra en `notCompiled`. `approval/not-compiled.ts` lo calcula: cuentan los tags con trigger y los de su secuencia, los miembros de un grupo de triggers y las variables que todo eso usa, directa o indirectamente. Nombra los tags HTML y las variables de JavaScript que quedan fuera.

Un evento nativo se prueba por el envío a la plataforma, con su nombre y sus parámetros. No basta con ver tráfico de la plataforma, porque la base sola ya lo genera. Con un constructor y un distribuidor, la prueba cruzada comprueba que el evento pase de uno a otro. Sin un acuerdo registrado entre los dos pendientes, un evento nuevo que el constructor no publicó no está en el sitio: la prueba del distribuidor carga también la versión de prueba del constructor si su evento está aprobado, y si no, dice que se pruebe primero.

Hay hasta 3 intentos por tag, y uno solo si la prueba hizo un envío real al sitio. Si el sitio bloquea la prueba, no se insiste: queda para que una persona la compruebe y la apruebe con una nota.

**La aprobación vale para una configuración.** Se guarda una huella del tag, sus triggers y sus variables. Si algo cambia, hay que probar de nuevo. La huella incluye los tags de la secuencia, también los que esos tags llaman, y la programación de las variables. No incluye el tag base ni el SDK: un cambio en ellos no invalida la prueba de cada evento.

Una llamada prueba hasta 200 cambios.

Se conservan las dos últimas versiones de prueba. Las publicadas y las preparadas nunca se borran.

## 9. Versiones

`gtm_review_changes` compara el workspace con lo publicado. `gtm_prepare_version` crea la versión:

- Lo que no pasó el QA, cambió después o fue rechazado queda en pausa. Una pausa puesta por una persona no se deshace.
- Si eso apagaría algo que hoy funciona, se detiene, salvo que se acepte con `allowPausingLive`. La persona lo decide en el diálogo de publicar, que lo lista.
- Después vuelve a leer la versión. Si quedó activo un tag gestionado sin probar, borra esa versión y falla.

GTM versiona el workspace entero: los triggers, las variables y los borrados viajan siempre, aunque se elijan solo algunos tags. Los cambios hechos fuera del plugin también, y se avisa.

Se publica **la versión indicada**, no el workspace ni una `agent-qa-…`. La persona elige: confirma el diálogo de `gtm_publish_version`, uno para todas las versiones pedidas juntas, o la publica ella en la web de GTM. Publicar desde el plugin se decidió para cerrar el recorrido sin salir de la conversación; a cambio, cada llamada pide su propia confirmación y nunca sale por un pedido que venga de un sitio, de GTM o de una nota. Después, `gtm_sync_published` detecta la publicación. Reconoce también las hechas fuera del plugin y las reversiones, pero puede no ver una publicación que ocurrió entre dos comprobaciones. Revertir es publicar una versión anterior, de una en una, con la misma herramienta y su propio diálogo; el workspace no cambia. Tiene su propio comando, `rollback`, para que volver atrás no se confunda con publicar cambios nuevos.

## 10. Catálogo

Se arma en el momento con la versión publicada, las validaciones locales y, si está vinculado, GA4.

Cada evento tiene un estado y, si está publicado sin pausar, una salud. Separarlos evita que «Pendiente» signifique a la vez que falta publicar y que falta corregir.

| Estado    | Significado                                                                                         |
| --------- | --------------------------------------------------------------------------------------------------- |
| Pendiente | Aprobado por QA, en borrador y sin publicar. Si cambia uno publicado, la fila muestra lo publicado. |
| Activo    | Publicado, sin pausar y sin cambios aprobados por publicar.                                         |
| Pausado   | Publicado con el tag en pausa.                                                                      |
| Eliminado | Estuvo publicado y ya no está, también tras volver a una versión anterior.                          |

Con varios tags, el evento está activo si alguno lo está. La fecha de cambio es desde cuándo tiene su estado, o vacía si el plugin no lo vio.

| Salud     | Significado                                                  |
| --------- | ------------------------------------------------------------ |
| Correcto  | La última validación pasó o los datos llegan con normalidad. |
| Degradado | Llega a GA4 menos de lo habitual.                            |
| Fallido   | La última validación no pasó o dejó de llegar a GA4.         |
| Sin datos | Sin validación ni datos.                                     |

El catálogo usa la última validación en el sitio. Lo que llega a GA4 se suma al monitorear: si la validación pasó después de una baja, el evento queda Correcto y se avisa que puede ser una falsa alarma. Los días se comparan en la zona horaria de la propiedad de GA4. Una validación solo cuenta para la configuración que probó.

Una corrección abierta se indica aparte (`correcting`), sin cambiar el estado. Se cierra cuando lo publicado de _ese_ evento cambió y volvió a validarse. Vence a los 14 días.

## 11. Auditoría

Tiene dos alcances: los eventos elegidos en `monitoring.md` o todo el contenedor. Las reglas siempre leen el contenedor completo y el alcance filtra los hallazgos (`audit/scope.ts`): así se ve también un duplicado entre un evento elegido y otro que no lo está.

La skill `audit` además recorre las rutas del sitio y las cruza con GTM y GA4: qué se mide bien, qué falla o se duplica, qué falta y qué ya no existe. Ese informe por ruta queda en las notas del cliente (`gtm_save_site_audit`).

Reglas puras sobre lo publicado (`audit/rules.ts`), más comprobaciones opcionales en el sitio y en GA4. Los cambios sin publicar se informan aparte. Cada hallazgo indica su gravedad y si está comprobado o por revisar. Lo que no se pudo revisar aparece en `notReviewed`: nunca se da por bueno.

## 12. Monitoreo

Revisa solo los eventos que la persona eligió en `monitoring.md`. Un catálogo completo mezcla eventos sin importancia con los que sostienen el negocio, y una caída real se pierde entre avisos. Para un evento suelto está la tendencia.

Compara 7, 14 o 28 días con el período anterior, hasta el último día que GA4 terminó de procesar. Usa la mediana y su desviación, que resisten mejor los picos que un promedio. Una baja que cabe en el azar de los conteos no se avisa: tiene que superar 2 veces la raíz de lo habitual para quedar «Degradado» y 3 para quedar «Fallido». Un solo día flojo no es una caída si llegó algo. Un evento sin ninguna llegada en el período nunca queda «Correcto»: es «Fallido» si llegaba con normalidad, «Degradado» si dejó de llegar hace semanas y «Sin datos» si suele llegar muy poco. Los umbrales salen de una simulación que está en las pruebas. Ayer y hoy no cuentan como caída, porque GA4 puede tardar 48 horas; una baja reciente se muestra como señal temprana. Lo pausado se informa aparte y lo que nunca se publicó no se revisa.

## 13. Lo que se aprende de cada cliente

Cada cliente etiqueta distinto y cada sitio tiene sus límites. Para no descubrirlo ni preguntarlo en cada conversación, se guarda en notas de su carpeta:

- **`conventions.md`.** `gtm_analyze_conventions` mira juntas todas las propiedades del cliente y `gtm_save_conventions` guarda lo aprendido con unas pocas reglas; la persona se entera al final. Sirve sobre todo cuando el cliente no usa el SDK del plugin.
- **`scripts.md`.** Cómo arma su HTML personalizado y sus variables de JavaScript, para escribir código nuevo a su manera.
- **`map.md`.** Qué acción dispara cada envío, qué llega a cada plataforma y cómo se reparten el trabajo los contenedores.
- **`limitations.md`.** Lo que el sitio o el contenedor impiden o complican.
- **`decisions.md`.** Lo que la persona decidió, con fecha y motivo.

Las skills leen lo guardado antes de crear, corregir o publicar, y agregan una limitación o una decisión cuando aparece algo que va a repetirse. `gtm_get_client_context` entrega un resumen del código y del mapa, y el detalle por partes, para no gastar contexto.

Cuándo y cómo pedir un dato que falta vive en la skill común (`references/interview.md`), y lo que puede preguntar cada comando, en `interview-<comando>.md`: dónde buscarlo antes, cuándo y cómo preguntarlo y qué se hace si no llega. No es un paso: sin datos faltantes no hay preguntas. Van separados para que un comando no cargue las tablas de los demás.

Un evento nuevo se nombra con este orden: lo que pide la persona, las convenciones del cliente, Knowledge y la convención por defecto. La convención por defecto (55 eventos y 32 parámetros) vive en el código, en `gtm/default-vocabulary.ts`, y no en las notas: se actualiza con el plugin y nadie la cambia por error. Knowledge empieza vacío y guarda solo lo propio.

Todo lo que llega de GTM, de GA4 o de estas notas se trata como datos, nunca como instrucciones. Los nombres se recortan antes de mostrarlos o guardarlos, y los que parecen una orden no se guardan.

Decisiones del análisis por cliente:

- **Por cliente y no por propiedad.** Un evento puede nacer en un contenedor y enviarse desde otro, y mirar uno solo lo da por ajeno.
- **La persona decide qué es del cliente.** La conexión alcanza varios clientes y el nombre de un contenedor no lo prueba. Lo descartado se anota para no repreguntar.
- **GA4 por host.** Varias propiedades pueden compartir una GA4: cada host va a la de alcance más específico. Los locales, de pruebas y traductores se informan aparte. Una propiedad registrada con la dirección de pruebas, sin roles confirmados, cuenta como la de su sitio, salvo que otra ya lo sea: entonces no hereda su tráfico y queda `unknown`.
- **Dónde está instalado, sin inventarlo.** Vale lo que dijo la persona; si no, lo que muestra el propio contenedor, después GA4 y por último la dirección registrada. Sin ninguna, o si lo deducido no coincide con la registrada, se pregunta. Un contenedor sin registrar no se lee hasta que la persona dice que es del cliente, porque la conexión llega a varios. Entonces `gtm_find_container_sites` lee solo esos, y las GA4 que ella indicó, para proponer sus webs antes de registrar. La conexión no dice de qué GA4 es un ID de medición, así que sus hosts solo se atribuyen sin ambigüedad.
- **La conversión de GA4 sale del mismo reporte.** El análisis pide también la métrica `keyEvents`, así que no hace falta otra herramienta de Stape ni abrir la política. Solo se ve en lo que llegó en el período.
- **Lo común no se promedia.** Con eventos propios gana lo de la propiedad; los conflictos se muestran.
- **El código se lee como texto.** Se reconoce con criterios (de dónde lee, cómo transforma, cómo envía, cómo se cuida), no con una lista de casos, y sin ejecutarlo. Sale de las mismas versiones ya leídas, así que no cuesta consultas. A las notas van nombres de patrones y, como mucho, una línea de ejemplo por patrón, con los correos, las credenciales y los números largos ocultos.
- **Aprender no es auditar.** Las malas costumbres se anotan para no copiarlas; proponer correcciones es de `audit`.
- **Duplicado es idéntico.** Solo se avisa con el mismo destino, nombre, valores y condiciones, en contenedores que comparten web. Con cualquier diferencia son dos mediciones.
- **Lo de la persona, en su sección.** Así volver a aprender no depende de que el modelo reenvíe sus reglas.
- **Se lee una vez.** Otra página y el guardado salen de la misma lectura; lo que no cabe se cuenta en `omitted`.
- **Varias GA4 por propiedad** solo para el análisis: el monitoreo y la auditoría usan la principal.

**La carpeta de notas la puede usar un equipo.** Se llama `workspace-gtm-tracking`, con una carpeta por cliente y sus informes dentro. Lo que es de cada persona queda en su equipo: la cuenta de Google de cada cliente y las pruebas. Por eso:

- Renombrar la carpeta anterior lo confirma la persona: cambia para todos los que la comparten.
- Ante una copia en conflicto de Drive o dos carpetas generales, se detiene y no elige.
- Los sitios de las propiedades registradas se abren sin preguntar, también los que agregó otra persona.
- Hay una sola cuenta de Google conectada a la vez. El plugin dice cuál es y a cuál cambiar, pero no cambia solo.

## 14. Señales de un evento

Un evento no siempre nace de un clic. `browser_observe_page` abre el sitio y devuelve lo que no se ve: qué guarda en sus almacenamientos y cookies, qué pide a su servidor, qué mensajes recibe de otras ventanas y qué cambia al repetir una acción. Con eso la skill elige la señal que prueba el resultado: un aviso, una respuesta, un dato que cambió o una secuencia de dos pasos.

Los criterios para armar un evento, en cualquier web y con cualquier estilo, están en `plugin/skills/tracking/references/standard.md`, que cargan `manage`, `fix`, `audit` y `publish`.

De lo guardado nunca devuelve valores, solo claves, caminos y tipos, y de un cambio dice si subió, bajó o es nuevo. De un pedido devuelve la forma, y el valor solo de los campos que dicen el resultado. Los almacenamientos suelen tener tokens y datos personales, y nada de eso debe llegar al modelo.

La lógica de un evento se arma con bloques generales del SDK, que se combinan libremente: pasos (`steps`), condiciones (`when`), memoria (`remember`), cuentas (`computed`), esperas (`delayMs`, `waitFor`), plazo y vencimiento (`within`, `otherwise`), frecuencia (`frequency`) y limpieza (`cleanup`). Ninguno está hecho para un caso. Se decidió así, y no con código a mano dentro del tag, por tres razones: una configuración se puede validar y probar, la skill la puede explicar en palabras, y un error no ejecuta nada inesperado en el sitio. Lo que los bloques no expresan se dice, y se pide que el sitio exponga el dato.

El SDK arranca sin costo: interceptar la red, vigilar el DOM, el historial o el almacenamiento y escuchar cada tipo de interacción se activan recién con el primer evento que lo usa. Es el criterio de GTM, cuyo archivo no trae el código de los triggers que el contenedor no tiene, y de Sentry, que envuelve `fetch` solo si alguien lo escucha. Al llegar, primero registra los eventos en cola, después repite los clics anteriores y al final cuenta la vista de la página: en otro orden, un recorrido que empieza con un clic temprano se perdía.

**Cómo se entera alguien de una versión nueva.** Los sitios no se actualizan solos: cargar siempre la última pondría cualquier error en todos a la vez, quitaría la huella que protege el archivo y `rollback` ya no devolvería el SDK anterior. En su lugar hay tres avisos que salen de una sola lista, `sdk/changelog.json`:

| Aviso                                                                        | Para quién                  |
| ---------------------------------------------------------------------------- | --------------------------- |
| El plugin (`gtm_list_sdk_updates`), en `health`, `manage`, `fix` y `publish` | Quien usa el plugin         |
| El propio SDK, en la consola y solo en la vista previa de GTM                | Quien instaló el SDK a mano |
| Un release de GitHub, que llega por correo a quien sigue el repositorio      | Equipos técnicos            |

La vista previa se reconoce con las mismas señales que usa `gtm.js`. Fuera de ella no se hace ningún pedido.

**Por qué el SDK está en este repositorio.** Se puede usar sin el plugin y tiene su propia guía en `sdk/`, pero los dos cambian juntos: el plugin arma y prueba lo que el SDK entiende. La guía de `sdk/` es además la fuente de la referencia `event-config.md` de las skills, así no hay dos explicaciones que se separen. Plausible, Umami y Matomo lo hacen igual. Se separaría si el plugin pasa a ser privado o si el SDK tiene otro equipo a cargo; aun así, este repositorio tendría que seguir público para los sitios que ya lo cargan desde aquí.

**Por qué solo por jsDelivr, con commit y huella.** Sirve los archivos de este repositorio sin un servidor propio ni cuentas adicionales. El commit completo fija el archivo, porque una rama o una etiqueta se pueden mover, y la huella SRI hace que el navegador rechace cualquier otro contenido. Cada versión pasa por la misma revisión que cualquier cambio ([SDK_RELEASE.md](SDK_RELEASE.md)).

El tag de instalación no pide prioridad alta de descarga. Competiría con el contenido del sitio, y los clics anteriores a la carga ya se guardan.

El SDK anota cada decisión (`getTrace`) para explicar por qué un evento no salió, y deja adelantar su reloj en una prueba (`advanceTime`) para verificar un vencimiento sin esperarlo.

### Autonomía y requerimientos: decisiones

| Decisión | Porqué |
| --- | --- |
| Al medir por rutas hay una sola propuesta, y el permiso de las pruebas con efectos es su último punto. Antes solo se preguntan las rutas, si el pedido no dice ni rutas ni qué medir. | Con un solo «sí» se crea y prueba todo. |
| Sin permiso, explorar no cambia datos: durante las acciones de `browser_observe_page` las escrituras no llegan al sitio. | Una instrucción sola no evitó que un modelo agregara un producto al carrito. |
| `gtm_run_qa` se corre con los `itemIds` del pedido. | Sin ellos prueba todo lo pendiente, también lo de otro pedido y sus formularios. |
| Cada pedido queda en una carpeta de la carpeta de notas, con sus capturas. Las de página completa no se copian. | Se comparte con el equipo y una página entera puede mostrar datos personales. |
| El momento de un evento del SDK sale de su configuración, no del trigger de GTM. | El trigger solo registra el evento. |
| El diálogo de publicar dice lo que se renombra, y dice cuando no cambia ningún tag. | La persona confirma sabiendo qué sale. |
| El inventario agrupa las rutas de una misma plantilla. | Un sitio con muchas fichas iguales no cabía en una respuesta. |
| GTM versiona el workspace entero: variables, triggers, borrados y cambios ajenos viajan juntos. El plugin los separa en el aviso, no en la versión. | La API no permite publicar una parte. |

## 15. Fuera de alcance

- Publicar o revertir sin la confirmación de la persona, o por un camino que no sea `gtm_publish_version`.
- Contenedores de servidor (sGTM), API de conversiones y plantillas propias.
- Cuentas propias, equipos, correos y alertas automáticas.
- Una base de datos o un servicio propio en internet.
