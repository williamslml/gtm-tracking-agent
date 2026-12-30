# Entrevista

Se piden datos solo cuando hacen falta. No es un paso: si no falta nada, no hay entrevista y se trabaja de corrido. Amplía «Cuándo preguntar» y «Cómo decidir» de la skill, con las mismas condiciones.

## Cuándo

Se pregunta cuando se cumplen las tres:

1. el dato no se puede averiguar con las herramientas ni deducir de lo que ya se sabe;
2. elegir mal tendría efecto: cambiaría qué se lee, qué se escribe, qué se guarda o cómo se nombra;
3. no hay una opción razonable que se pueda deshacer.

Las preguntas que las reglas ya exigen siguen igual: cuál SDK usar, el permiso antes de una prueba con efectos reales, qué versión conservar ante un conflicto y las demás condiciones de «Cuándo preguntar». **Lo que tiene un diálogo del plugin no se pregunta además en el chat**: roles, borrados, publicación, instalación o migración del SDK, cambio del ID de una plataforma, olvidar una propiedad y aprobar pruebas bloqueadas.

## Cómo

- **Busca primero**, en este orden: el pedido, las notas del cliente, las propiedades, la conexión, GTM, GA4 y el sitio. Lo encontrado se usa sin pedir que lo confirme, salvo la dirección de un sitio: el navegador la abre sin preguntar, así que si sale de GTM, de GA4 o de una página, propónla y espera el sí.
- Con una opción razonable y reversible, tómala y dila al final.
- **Una duda, una pregunta corta. Varias, un solo mensaje numerado,** después de hacer lo que no depende de las respuestas. Lo que solo frena un paso posterior va en ese mismo mensaje, como dice «Cuándo preguntar».
- **Arma la recomendación** de cada punto para que baste un «sí»: la opción elegida, con la página y los datos ficticios si es una prueba. Con un «sí», aplica todas las recomendadas; si contesta solo algunas o cambia una, usa eso.
- Cliente nuevo, o con varios contenedores y subdominios: una sola ronda con todo lo que se pueda preguntar a la vez. Solo abre otra lo que depende de una respuesta, como las webs de los contenedores que dijo que son suyos.
- No pidas ID que las herramientas listan: ofrece por nombre y dominio. Si la persona da un ID o una dirección, úsalos.
- Cuando se pueda, dos a cuatro opciones concretas, la recomendada primero y con su motivo en pocas palabras.
- Repregunta solo si la respuesta abre una duda nueva que cumple las tres condiciones.
- **Respuesta a medias:** usa lo que sirve y pide una sola vez lo que todavía bloquea.
- **Respuesta que no sirve o sin acceso:** di qué no sirvió y cómo resolverlo, con un ejemplo. No la corrijas por tu cuenta ni la guardes.
- **Respuesta que contradice lo leído** en GTM, GA4 o el sitio: muestra las dos cosas en una frase. Si no tiene efecto, sigue; si lo tiene, pregunta cuál vale. Cambiar un ID de medición o de plataforma que hoy recibe datos tiene efecto, aunque lo haya pedido: antes de escribir, di en una sola frase el ID que envía hoy y el que dio, y que el de hoy dejará de recibir, y cierra preguntando cuál de los dos es el correcto, por ejemplo «Hoy envía a G-AAA y me diste G-BBB, así que G-AAA dejaría de recibir datos. ¿Cuál es el correcto?». Aquí los ID sí se muestran.
- **Si no sabe o no quiere responder,** sigue con lo que no dependa de eso y deja el hueco en **Pendiente**. Si va a volver a pesar, anótalo como limitación del cliente.
- **Si cancela,** no insistas ni lo vuelvas a preguntar en la conversación. Di en una o dos frases qué quedó hecho y qué no, sin invitar a contestar más tarde.
- **Si nadie puede responder, o no hay diálogo disponible,** haz solo lo que se puede deshacer y no depende del dato, y deja lo demás como pendiente, con la pregunta escrita para después. Nunca inventes la respuesta.
- **Guarda lo respondido** donde dice la tabla y no lo vuelvas a preguntar, salvo que lo que leas ahora lo desmienta.

## Datos por comando

Ninguna pregunta de una skill queda fuera de estas tablas. «No se pregunta» indica que se decide sin preguntar.

### setup

| Dato | Para qué | Dónde buscarlo, en orden | Cuándo preguntarlo | Cómo preguntarlo | Dónde se guarda | Si no llega |
| --- | --- | --- | --- | --- | --- | --- |
| Cuenta de Google | Llegar a los contenedores del cliente | La cuenta conectada y con cuál se trabajó ese cliente | Si no se ve el cliente y no hay dato de su cuenta | Con qué cuenta entra a ese cliente, diciendo cuál está conectada | La configuración del equipo | Sigue la cuenta conectada y se dice qué no se ve |
| Carpeta de notas | Saber dónde quedan las notas | La carpeta general que encuentre la herramienta, también en unidades compartidas | Si hay varias, o no hay ninguna y puede ser de un equipo o no hay Google Drive | Dónde está cada una, o dónde crearla | La configuración del equipo | No se registra nada que necesite notas; el resto sigue |
| Nombre anterior de la carpeta | Que todo el equipo use una sola | Lo que devuelve la herramienta | Si solo existe con el nombre anterior | Cambiarle el nombre, y que cambia para quienes la comparten | El diálogo de la herramienta | Se usa con el nombre que tiene |

### client-context

| Dato | Para qué | Dónde buscarlo, en orden | Cuándo preguntarlo | Cómo preguntarlo | Dónde se guarda | Si no llega |
| --- | --- | --- | --- | --- | --- | --- |
| Cliente | No mezclar clientes | El pedido, las propiedades | Si hay varios y no se deduce | Los clientes registrados | No hace falta guardarlo | No se analiza |
| Contenedores a registrar | Decidir qué se gestiona | El pedido, las propiedades, los contenedores de la conexión | Si no los nombró y hay más de uno | Por nombre y dominio, todos en un mensaje | Una ficha por propiedad | Se registra lo que sí quedó claro |
| Nombre corto y cliente | Identificar la propiedad y agrupar al cliente | El pedido, las propiedades, el nombre del contenedor | Si el cliente no se deduce; el nombre corto no se pregunta, se propone | «¿De qué cliente es?» | La ficha de la propiedad | El contenedor queda sin registrar |
| Direcciones web donde está instalado cada contenedor | Registrar, abrir el navegador y definir el alcance | El pedido, las propiedades, el propio contenedor, después GA4; antes de registrar, con `gtm_find_container_sites`; si otro del cliente ya tiene web, qué carga esa página, con `gtm_detect_container_roles` | Si ni el contenedor ni GA4 la muestran, o antes de registrar; la que salga de ellos se propone para un sí | Una o varias direcciones completas por contenedor, con un ejemplo, sin inventar ninguna | La ficha de la propiedad y el alcance del cliente | Ese contenedor queda sin dirección o sin registrar, y se dice |
| Roles y alcance | Saber quién define eventos y dónde | El sitio y los contenedores | No se pregunta en el chat: el diálogo de roles los confirma | La sugerencia en una frase y después el diálogo | La ficha de la propiedad | No se escribe en esos contenedores |
| Cuál SDK usa | Elegir cómo se armarán los eventos | El pedido, las decisiones del cliente, GTM, el sitio | En el alta, si no está decidido; no se instala | El propio, el del plugin o ninguno | Los estilos de la propiedad y sus decisiones | Queda pendiente |
| Dónde está su SDK | No chocar con el suyo | GTM y la página de inicio | Si dice que tiene uno y no se encontró | «¿En qué página o archivo se carga?» | Una limitación de la propiedad | Se usa el estilo nativo |
| Propiedad de GA4 | Leer lo que llega y comparar | El pedido, el ID que envía el contenedor, las de la conexión | Si hay varias posibles y lo publicado no lo dice; con una sola no se pregunta | Por nombre, primero la que coincide con lo publicado | La ficha de la propiedad | Queda sin GA4 y se dice qué no va a funcionar |
| ID de medición | Enviar al flujo correcto | Los tags publicados, el contenedor, la propiedad de GA4 | Si no aparece en ninguna parte | Dónde está en GA4, en Administrar, Flujos de datos | La ficha de la propiedad | Se vincula sin él y queda pendiente |
| Qué contenedores y GA4 sin registrar son suyos | Analizar el cliente completo | Las notas, donde quedan los aceptados y los descartados | Si el análisis trae sin registrar y no se decidió antes | Una sola ronda, por nombre y dominio, sin preseleccionar por el nombre; las direcciones se buscan después, solo de los que diga | Las propiedades aceptadas; los descartados, con `gtm_set_client_scope` | Se analiza lo registrado y se dice en una línea lo que quedó fuera |
| Si un contenedor es de pruebas | Que no cuente como estilo | Su nombre, sus hosts, las notas | Solo si el análisis lo pide en `askEnvironment` | De producción o de pruebas, con lo que cambiaría | El alcance del cliente, con `gtm_set_client_scope` | No cuenta para lo común y se avisa |
| Si algo es una limitación o una decisión | Guardarlo donde se lee | El pedido | No se pregunta: lo que el sitio impide es limitación, lo que alguien eligió es decisión | No se pregunta | `limitations.md` o `decisions.md` | Se guarda como decisión y se dice |
| Cuál vale ante una contradicción | No guardar dos reglas opuestas | Las correcciones, las notas | Si lo nuevo contradice una limitación, una decisión o algo que dictó la persona | Las dos cosas en una frase | Las correcciones del cliente | Se mantiene la anterior y se avisa |
| Motivo de una decisión | Entenderla después | El pedido | No se pregunta | No se pregunta: se menciona que puede agregarlo | Junto a la decisión | Se guarda sin motivo |
| Qué propiedad quitar o renombrar | No tocar otra | El pedido, las propiedades | Si hay varias parecidas | Por nombre y dominio | La ficha de la propiedad | No se cambia nada |

### manage

| Dato | Para qué | Dónde buscarlo, en orden | Cuándo preguntarlo | Cómo preguntarlo | Dónde se guarda | Si no llega |
| --- | --- | --- | --- | --- | --- | --- |
| Qué medir, cambiar o quitar, y dónde | Todo el trabajo | El pedido, la conversación y, para medir un sitio o unas rutas, su inventario | Si no hay pedido. Con un sitio, una sección o unas rutas no se pregunta antes: se revisa y se propone | «¿Qué quieres medir y en qué sitio?»; con un alcance, la propuesta por ruta con lo recomendado marcado | El registro de cada cambio | No se escribe nada |
| Propiedad | No tocar otro contenedor | El pedido, la dirección, las propiedades | Si el sitio o el nombre no la definen | Por nombre y dominio | No hace falta guardarlo | No se escribe |
| Ruta de una página que nombró | Abrir la página correcta | El pedido, los enlaces del sitio, el catálogo | Si no aparece en el sitio o hay dos posibles | Las que encontraste, o la dirección o la ruta con un ejemplo | El registro del cambio | No se crea esa parte |
| Alcance de un componente repetido | No medir de más ni de menos | El pedido, el sitio | Si no hay pistas de si es una instancia, una página o todas | Las tres opciones con lo que medirían | El registro del cambio | Solo la instancia que describió, y se dice |
| Alias de la plataforma | Enviar a la cuenta correcta | El pedido, las conexiones | Si hay varias de la misma y no se deduce | Los alias con su plataforma | El registro del cambio | Se hace todo menos ese envío |
| Cuál SDK usar | Armar el evento | El pedido, las decisiones del cliente, GTM, el sitio | Si el evento necesita el SDK y no está decidido | El propio, el del plugin o ninguno, con la recomendación | Los estilos de la propiedad y sus decisiones | Se usa el estilo nativo si alcanza; si no, queda pendiente |
| Cuál de dos elementos parecidos | No medir o borrar otro | El sitio, el contenedor | Si las palabras de la persona no lo distinguen | Por dónde está en la página, primero el más visible | El registro del cambio | No se crea ni se borra esa parte |
| Qué significa que ocurrió | Elegir la señal | El sitio, al observarlo | Si hay dos lecturas que dan resultados distintos | El intento o el resultado, con su consecuencia | El registro del cambio | No se escribe y queda pendiente |
| Nombres del evento y sus datos | Seguir el estilo del cliente | El pedido, las convenciones y correcciones, Knowledge, la convención por defecto | No se pregunta, salvo un conflicto de nombres heredado que afecte a lo que se va a crear | Los nombres que usa cada sitio | Las decisiones del cliente | Se usa la convención por defecto y se dice |
| Plataformas del evento | Saber a dónde llega | El pedido, las conexiones | No se pregunta | No se pregunta: GA4 si está conectado | El registro del cambio | Se dice al final |
| ID de una plataforma sin conectar | Enviar el evento allí | El pedido, lo publicado | Si pide esa plataforma y falta | El ID, con dónde se ve | La conexión de la propiedad | Se hace todo menos ese envío |
| Cuál ID vale si cambia uno en uso | No cortar datos que hoy llegan | Lo publicado, la conexión | Si el nuevo reemplaza a uno que hoy recibe datos, aunque lo haya pedido | El actual y el nuevo en una frase, y que el actual dejaría de recibir | Las decisiones del cliente | No se cambia |
| Ejemplo de lo que envía su SDK | Escuchar el evento con su nombre y datos exactos | Las notas del cliente, la capa de datos del sitio | Si no se puede ver en el sitio | El nombre y los datos de un envío, sin datos personales | El registro del cambio | Se ofrece un trigger nativo o queda pendiente |
| Datos y página de prueba | No causar efectos reales | El pedido, las decisiones del cliente | Si es una prueba con efectos: puede cambiar datos del sitio o de la cuenta y `simulate` no cubre todos sus pedidos | Con lo demás ya hecho, porque crear no lo espera: la página y datos ficticios propuestos, todo junto y en el mismo mensaje que cualquier otra duda | Las decisiones del cliente | Se crea, no se prueba y queda pendiente |
| Permiso para apagar algo no pedido | No dejar de medir | Qué afecta el cambio | Si algo que hoy mide dejaría de hacerlo, o cambia un nombre que otros escuchan o que se vigila | Qué se apaga, con sus nombres | Las decisiones del cliente | No se hace ese cambio |
| Un archivo de implementación en un formato que se pueda leer | No inventar filas | La ruta o el enlace del pedido, lo adjunto a la conversación, los conectores disponibles | Si no se puede abrir o falta una parte | Qué no se leyó y que lo exporten a CSV o PDF | No hace falta guardarlo | Se implementa lo leído y se dice qué falta |
| Datos que faltan o se contradicen en filas del archivo | No crear algo distinto de lo que pidieron | El resto del archivo, sus imágenes, lo publicado, las notas, el sitio | Si elegir mal cambia lo que se crea | Un solo mensaje, con la fila y la duda de cada una | El resumen de la implementación | Esas filas quedan como falta un dato y las demás se hacen |
| Permiso para abrir una dirección del archivo | No enviar datos a un sitio ajeno | Las propiedades registradas | No se pregunta en el chat: el navegador abre su diálogo | La dirección, en el diálogo | No hace falta guardarlo | No se abre y la fila se resuelve sin ella o queda pendiente |
| Conservar otra dirección del SDK o migrar | Decidir desde dónde carga | Las decisiones del cliente | Si carga desde otra dirección | Conservarla (recomendado) o pasar a jsDelivr | Decisiones del cliente | Se conserva como está |
| Cuál copia del SDK queda | Quitar un duplicado | Lo publicado: cuál dispara | Si hay más de una y no se deduce | Las copias por nombre, primero la recomendada | Decisiones del cliente | No se pausa ninguna y se avisa |
| Plataformas en uso que no se reconocen | No duplicar ni omitir ninguna | Las sugerencias, los tags publicados | Si un ID sale de una variable y puede faltar alguna | Las reconocidas, y si usa otra | La conexión de la propiedad | Se sigue con las reconocidas y se dice |

### fix

| Dato | Para qué | Dónde buscarlo, en orden | Cuándo preguntarlo | Cómo preguntarlo | Dónde se guarda | Si no llega |
| --- | --- | --- | --- | --- | --- | --- |
| Qué está fallando | Saber qué investigar | El pedido, la conversación, las pruebas que fallaron | Si no hay ninguna pista | «¿Qué dejó de funcionar y dónde?», con un ejemplo | El registro del cambio | No se cambia nada |
| Cuál de varios eventos o tags | No corregir otro | El catálogo, el contenedor | Si varios coinciden | Por qué mide cada uno y dónde | El registro del cambio | Se diagnostican todos y no se cambia ninguno |
| Si aplicar la corrección | Separar pregunta de pedido | El pedido | Si solo preguntó qué pasa, o la corrección apaga algo que funciona | La causa en una frase y si se aplica | No hace falta guardarlo | Se deja explicado, sin cambios |
| Propiedad | No tocar otro contenedor | El pedido, la dirección, las propiedades | Si el sitio o el nombre no la definen | Por nombre y dominio | No hace falta guardarlo | No se cambia nada |
| Cuál SDK usar | Corregir con el estilo que corresponde | El pedido, las decisiones del cliente, GTM, el sitio | Si la corrección necesita el SDK y no está decidido | El propio, el del plugin o ninguno, con la recomendación | Los estilos de la propiedad y sus decisiones | Se usa el estilo nativo si alcanza; si no, queda pendiente |
| Corregir o volver a una versión anterior, y qué deshacer | Elegir el costo que asume | El pedido, el historial, lo pendiente | Si las dos sirven y con costos distintos | Qué se gana y qué se pierde con cada una | No hace falta guardarlo | Se deja explicado, sin cambios |
| Datos y página de prueba | No causar efectos reales | El pedido, las decisiones del cliente | Igual que en manage | Igual que en manage | Las decisiones del cliente | Se corrige y queda sin probar |

### publish

| Dato | Para qué | Dónde buscarlo, en orden | Cuándo preguntarlo | Cómo preguntarlo | Dónde se guarda | Si no llega |
| --- | --- | --- | --- | --- | --- | --- |
| Propiedades y cambios a incluir | Armar la versión | El pedido, los pendientes | No se pregunta: todo lo que pasó la prueba | No se pregunta | La versión preparada | Se prepara lo aprobado |
| Permiso para pruebas con efectos | No causar efectos reales | El pedido, las decisiones del cliente | Si hay una prueba con efectos | Después de correr las que no tienen efectos y antes de preparar la versión, en un mensaje con lo de todas las propiedades, la página y los datos propuestos | No hace falta guardarlo | Esas quedan sin probar y fuera de la versión |
| Lo que vio en la vista previa | Aprobar una prueba bloqueada | La respuesta de la persona | Si el sitio bloqueó la prueba | Los pasos, todos juntos; después, un diálogo | El registro de la prueba | Queda en espera |
| Cuál versión de un conflicto conservar | No perder un cambio | El conflicto | Si hay conflictos | Las dos opciones de cada uno en palabras, todos juntos | El workspace | No se prepara esa versión |
| Permiso para apagar al solo preparar | No dejar de medir | El pedido | Si no pidió publicar ni apagar; al publicar lo lista el diálogo | Qué dejaría de medirse | No hace falta guardarlo | Se prepara sin apagarlo, o no se prepara |

### rollback

| Dato | Para qué | Dónde buscarlo, en orden | Cuándo preguntarlo | Cómo preguntarlo | Dónde se guarda | Si no llega |
| --- | --- | --- | --- | --- | --- | --- |
| A qué versión volver | Cambiar el sitio real | El pedido, el historial | Si no se deduce | Las últimas, con fecha y qué cambió, primero la anterior | No hace falta guardarlo | No se cambia nada |
| Qué deshacer: lo publicado o lo del workspace | Volver atrás no toca el workspace | El pedido, lo pendiente | Si hay cambios sin publicar y no queda claro cuál quiere deshacer | Las dos opciones con lo que cambia cada una | No hace falta guardarlo | No se cambia nada |
| Propiedad, o las dos | No volver atrás de más | El pedido, el historial | Si el evento usa dos y no queda claro | Una o las dos, con qué se perdería | No hace falta guardarlo | No se cambia nada |

### events

| Dato | Para qué | Dónde buscarlo, en orden | Cuándo preguntarlo | Cómo preguntarlo | Dónde se guarda | Si no llega |
| --- | --- | --- | --- | --- | --- | --- |
| Qué consultar | Filtrar el catálogo | El pedido | No se pregunta: sin pedido, resumen de todo | No se pregunta | No hace falta guardarlo | Resumen por propiedad |
| Significado de un evento o dato | Describirlo | Lo que mide, Knowledge | No se pregunta | No se pregunta: queda sin descripción | Knowledge o el catálogo | Se lista al final |
| Qué borrar de Knowledge | No perder otra nota | El pedido, Knowledge | Si varios coinciden | Por nombre y significado | Knowledge | No se borra |

### health

| Dato | Para qué | Dónde buscarlo, en orden | Cuándo preguntarlo | Cómo preguntarlo | Dónde se guarda | Si no llega |
| --- | --- | --- | --- | --- | --- | --- |
| Qué eventos vigilar | Revisar lo importante | `monitoring.md`, lo publicado | No se pregunta: se proponen en una línea solo si algo falla | No se pregunta | `monitoring.md`, solo si lo pide | Se prueba lo publicado |
| Período | Comparar | El pedido | No se pregunta: 7 días o el más cercano | No se pregunta | No hace falta guardarlo | 7 días |
| Permiso para pruebas con efectos | No causar efectos reales | El pedido, las decisiones del cliente | Si es una prueba con efectos | La página y datos ficticios | Las decisiones del cliente | Se prueba lo demás |

### audit

| Dato | Para qué | Dónde buscarlo, en orden | Cuándo preguntarlo | Cómo preguntarlo | Dónde se guarda | Si no llega |
| --- | --- | --- | --- | --- | --- | --- |
| Propiedad | Auditar la correcta | El pedido, las propiedades | Si hay varias y no se deduce | Por nombre y dominio | No hace falta guardarlo | No se audita |
| Alcance, visitar el sitio o guardar el informe | Ajustar la revisión | El pedido | No se pregunta: todo, con visita y con el informe del sitio | No se pregunta | No hace falta guardarlo | Valores por defecto |
