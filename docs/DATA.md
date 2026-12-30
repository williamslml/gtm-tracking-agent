# Datos

No hay base de datos. Cada dato vive en un solo lugar.

| Dato | Dónde | Por qué ahí |
| --- | --- | --- |
| Lo publicado, versiones y catálogo | GTM, leído en cada consulta | Una copia se desactualiza cuando alguien cambia algo en GTM. `catalog.md` es para leer: el plugin nunca decide con él. |
| Métricas | GA4, leído en cada consulta | GA4 corrige sus datos hasta 48 horas después. |
| Propiedades, roles, Knowledge, catálogo, eventos vigilados e informes | Notas `.md` en la carpeta elegida | Se leen, se editan y se comparten sin el plugin. |
| Pendientes, resultados de QA y consentimientos | `state.json`, en este equipo | Son la prueba de que algo se revisó. En una carpeta compartida, alguien podría convertir un fallo en una aprobación sin querer. No lleva firma: ver [límites](SECURITY.md#límites-reales). |
| Acceso a Google | `google.enc`, en este equipo | Nunca sale en claro del equipo. |

## Carpeta de datos

Claude Code la asigna: `%USERPROFILE%\.claude\plugins\data\gtm-tracking-gtm-tracking-agent`. El servidor la recibe en `GTM_AGENT_DATA_DIR`.

| Archivo | Contenido |
| --- | --- |
| `state.json` | Estado local (abajo). |
| `google.enc` | Tokens de Stape y lista de cuentas, cifrados con AES-256-GCM. Si ya no se puede abrir, se aparta con el sufijo `.unreadable-<fecha>` y no se borra solo. |
| `gtm-versions/` | Versiones de GTM ya leídas, cifradas con la misma llave que `google.enc`. Solo ahorran consultas: si una no se abre, se lee otra vez de GTM. Se puede borrar. |
| `credentials.key` | Llave de ese cifrado, protegida por Windows (DPAPI) para tu usuario. No sirve en otro equipo ni con otro usuario. |
| `evidence/` | Resultados del QA, con los datos personales ocultos, sus capturas, que son imágenes y no se limpian, y respuestas demasiado largas. Se borran a los 90 días. |
| `inventory/` | Avance del inventario de rutas de cada propiedad, con las rutas tal como se abrieron. |
| `locks/` | Turnos para que dos sesiones no se pisen. |
| `notas/` | Notas, solo mientras no elijas una carpeta. |

### state.json

Se escribe completo y de una vez, con turno entre procesos.

| Campo | Contenido |
| --- | --- |
| `version` | `1`. |
| `notesFolder` | Carpeta de notas elegida. |
| `clientAccounts` | Con qué cuenta de Google se trabaja cada cliente en este equipo. Se anota al registrar sus propiedades, al ver sus contenedores con la cuenta conectada y al confirmar la primera escritura. Nunca va a las notas. |
| `properties` | Por propiedad: workspace activo, environment de QA, tag del SDK, su última comprobación y la última versión opcional que se avisó, confirmación de escritura (cuenta de Google, cuenta de GTM, ID interno y el `GTM-…` que se mostró) y de roles, versiones preparadas y publicaciones vistas (50 de cada una), validaciones y correcciones por tag. |
| `pendingItems` | Cambios por probar: entidad, prueba (`qaSpec`), estado, último resultado, huella probada y huella aprobada, notas de aprobación o rechazo, requerimiento al que pertenece (`requirementId`), valores vistos por parámetro (`parameterValues`) y evidencia de la última prueba (`evidence`). |
| `managedEntities` | IDs de lo que creó o adoptó el plugin en GTM y, si está en pausa, el motivo. |
| `consents` | Plataformas conectadas y quién aceptó su plantilla. |
| `contracts` | Eventos que pasan de un contenedor a otro. |
| `rejections` | Rechazos con su motivo. |
| `tagPlacement` | Si cada contenedor es independiente o se separan por tipo. |
| `notedParameters` | Parámetros que el plugin escribió en cada evento de un requerimiento. Los demás son de la persona y no se quitan. |

Si `containers.md` pasa una propiedad a otro contenedor, al confirmar la primera escritura en él se quita lo que solo valía en el anterior: workspace activo, pendientes, consentimientos, rechazos y el resto de su estado. La confirmación de roles se conserva y lo que creó el plugin queda recordado por contenedor.

De una prueba que se repite sin aprobar se guardan los últimos cinco intentos reemplazados. Lo aprobado, lo rechazado y lo ligado a un requerimiento se conserva siempre.

Si el archivo está dañado, el plugin se detiene y lo dice. No lo reemplaza por uno vacío, porque perdería las aprobaciones sin avisar. Para empezar de nuevo, cámbiale el nombre: habrá que repetir el QA y los consentimientos.

## Carpeta de notas

Se llama `workspace-gtm-tracking`, con una carpeta por cliente, y se elige con `/gtm-tracking:setup`. Con Google Drive para computadoras se busca en tu unidad y en las unidades compartidas (la raíz de cada una y sus carpetas directas; una carpeta compartida contigo aparece si le agregaste un acceso directo en tu unidad). Si existe se usa y si no se crea: compartida, un equipo trabaja con los mismos clientes, convenciones y decisiones. La primera vez copia ahí las notas locales. Si la carpeta deja de estar disponible, el plugin da un error en lugar de empezar otra.

```text
workspace-gtm-tracking/
  glossary.md
  <Cliente>/
    containers.md
    conventions.md
    scripts.md
    map.md
    decisions.md
    limitations.md
    catalog.md
    parameters.md
    monitoring.md
    reports/audit_<propiedad>_<fecha>.md     también catalog_… e implementation_…
    work/AAAA-MM-DD_descripcion/             el .md del requerimiento e img/
```

`glossary.md` es Knowledge: el vocabulario propio de eventos y parámetros.

Antes la carpeta general se llamaba `GTM Tracking Agent`. No se renombra sola: renombrar una carpeta compartida la cambia para todo el equipo, así que `gtm_set_notes_folder` lo hace solo cuando la persona lo confirma en un diálogo, y quien prefiera puede seguir usándola. Un equipo que todavía apunta al nombre anterior y ya no la encuentra usa la que está al lado con el nombre nuevo. Con las dos en el mismo lugar, el plugin se detiene y no elige. Una versión anterior del plugin no la encuentra tras el cambio de nombre y da un error; no crea otra.

Dentro, una carpeta creada antes usaba otros nombres (`knowledge.md`, `knowledge/catalogo.md`, `work/informes/`…). El plugin la renombra sola la primera vez que usa cada nota, sin tocar su contenido. Si encuentra a la vez la nota con el nombre anterior y con el nuevo, se detiene y lo dice: no elige cuál vale.

Los informes van siempre en la carpeta del cliente; uno de todos los clientes se parte en uno por cliente. Una carpeta antigua puede tener además `_reports/`: el plugin ya no la usa, y no la borra ni la mueve.

Todo lo que el plugin guarda en esta carpeta es `.md`, salvo las capturas de `img/` en cada requerimiento, que se copian de las pruebas que pasaron; las de página completa no. Los resultados del QA quedan en el equipo.

Las notas se guardan en UTF-8. Si una está en otra codificación, el plugin se detiene, dice cuál es y no la reescribe. Una carpeta cuyo nombre no puede ser el de un cliente (más de 80 caracteres o un nombre reservado de Windows) no se lee. Las fechas son las del equipo que las escribe.

El plugin lee cada archivo antes de escribirlo y solo cambia la tabla que corresponde. Puedes agregar texto alrededor.

Cuando dos equipos guardan la misma nota a la vez, Google Drive deja una copia con ` (1)` o «conflicto» en el nombre. Con una copia junto a una nota, el plugin no elige: se detiene al usarla, nombra los dos archivos y `gtm_diagnose` lista todas. La persona pasa a la nota lo que valga y borra la copia.

### containers.md

Una sección por propiedad:

```markdown
## Tienda

| Concepto | Valor |
|---|---|
| Contenedor | GTM-XXXXXXX |
| ID de cuenta | 100000000 |
| ID interno | 200000000 |
| Sitio | https://www.ejemplo.com |
| Estilos de etiquetado | SDK · nativo |
| Estado | conectado |
| Roles | constructor · distribuidor |
| Alcance | subdominio |
| Dominio | www.ejemplo.com |
| Propiedad de GA4 | 300000000 |
| Zona horaria | America/Lima |
```

También admite Descripción, Rutas, Recibe eventos de, ID de medición y Otras propiedades de GA4 (cada una como `300000001 G-XXXXXXXXXX`). Las listas se separan con un punto medio entre espacios. Las filas y columnas que agregues se conservan. También las celdas de más y las otras tablas: el plugin encuentra la suya por sus títulos, aunque haya otra antes, una columna al medio o falte la línea de guiones. Una sección termina en el siguiente título `#` o `##`. Si ya hay una carpeta de cliente que solo cambia en mayúsculas o en cómo se guardó la tilde (macOS), se usa esa. El nombre de la propiedad es único entre todos los clientes, tiene hasta 60 caracteres y no lleva `#`, `|`, `·`, `,` ni `;`.

Al renombrar una propiedad se actualizan los títulos de todas las notas del cliente y las secciones de sus requerimientos, y su ficha pasa entera, con lo que escribiste en ella. Al olvidarla, lo que se vigila, los parámetros descritos y el catálogo quedan marcados « · olvidada »: otra con el mismo nombre no los recibe.

Puedes editarlo a mano. Si cambias el contenedor o los roles, el plugin vuelve a pedir la confirmación antes de escribir en GTM.

### parameters.md

Una sección por propiedad con la tabla `Evento | Parámetro | Descripción`. Describe lo que significa cada parámetro en ese sitio. Las columnas que agregues se conservan.

### catalog.md

Todos los eventos del cliente publicados o aprobados en borrador, una sección por propiedad: `Evento | Qué mide | Plataforma | Tag | Se activa con | Datos | Valores posibles | Estado | Fecha de cambio | Salud | Versión | Requerimiento`. Con constructor y distribuidor hay una sola fila, en la tabla del constructor; la relación sale de «Recibe eventos de». Se actualiza al aprobar una prueba, después de publicar y con `gtm_save_catalog`. Al regenerar desde otro equipo se conservan las filas eliminadas y pendientes y los valores que ese equipo no sabe; la nota nunca decide una aprobación ni una publicación. Lo que mide cada evento sale de `glossary.md` y el significado de cada dato, de `parameters.md`. Una columna que agregues sigue con su evento al regenerar. Un valor que no se sabe figura `sin confirmar` y una lista incompleta, con `ejemplos`.

### monitoring.md

Los eventos que la persona eligió vigilar, una sección por propiedad: `Evento | Por qué importa`. El monitoreo revisa solo estos; la auditoría, estos o todo el catálogo, según lo que se pida. Se cambia con `gtm_set_monitored_events` o a mano. No guarda resultados: se leen de GA4 en cada consulta. Las columnas que agregues y las filas sin evento se conservan.

### conventions.md

Cómo etiqueta el cliente. La escribe `gtm_save_conventions` y el plugin la sigue al crear eventos nuevos. Cada propiedad tiene dos secciones: `## <propiedad>` con `Aspecto | Lo que usa` (fecha, contenedor, entorno, dónde está instalado, hosts, nombres, estilo, parámetros y triggers más usados, fuentes de los datos, nombres de tags, triggers y variables, carpetas, dimensiones de GA4 y sus reglas) y `## <propiedad> · eventos` con `Evento | Parámetros | Plataformas | Se activa con`.

Las secciones del cliente terminan en `· cliente`, que ningún nombre de propiedad puede usar:

| Sección | Columnas | Quién la escribe |
| --- | --- | --- |
| `Común · cliente` | `Aspecto \| Lo que usa` | Generada. Se quita si ya no hay nada común. |
| `Conflictos · cliente` | `Qué \| Detalle` | Generada. |
| `Análisis · cliente` | `Dato \| Valor`: fecha, período, propiedades leídas, hosts y contenedores sin registrar | Generada. Con ella se avisa que conviene volver a aprender. |
| `Correcciones · cliente` | `Fecha \| Propiedad \| Corrección \| Motivo`; `todas` vale para el cliente. Lo descartado en `Alcance · cliente` se guarda como una huella, no como ID. Al renombrar una propiedad se actualizan sus filas y títulos; al olvidarla quedan marcados « · olvidada » | La persona, a mano o con `kind: 'correction'`. No se reescribe y vale por encima de lo generado. |
| `Alcance · cliente` | `Tipo \| Valor`: `Contenedor descartado`, `GA4 descartada`, `Entorno de pruebas`, `Producción` o `Instalado en` (`<propiedad> → <host>`) | `gtm_set_client_scope`, o a mano. |

Las columnas y secciones que agrega la persona se conservan: al volver a aprender, cada celda sigue con su fila (la que tiene el mismo texto en la primera columna) y se va con ella si esa fila ya no se genera. En `Estilo`, `sin determinar` es que hay eventos publicados, pero ninguno usa un trigger propio que diga con qué estilo se hizo. Si la nota no alcanza para todas las propiedades, la fila «Propiedades sin analizar» dice cuáles faltan.

Una nota anterior se sigue leyendo. La primera vez que se vuelve a guardar, sus reglas pasan a `Reglas anteriores · cliente` para no perderlas; ahí no tienen la autoridad de una corrección, y `gtm_get_client_context` las entrega como `previousRules`. El texto que la persona escribe fuera de las tablas se conserva.

### scripts.md

Cómo arma el cliente su código propio. La escribe `gtm_save_conventions`. `## Patrones · cliente` tiene `Aspecto | Patrón | En cuántos | Ejemplo` (los aspectos son Lee, Transforma, Envía, Cuida, Organiza y No copiar) y cada propiedad, `## <propiedad>` con `Script | Tipo | Lee | Transforma | Envía | Cuida | Organiza | No copiar | Carga | Usos`. No guarda código completo: como mucho un fragmento de una línea por patrón, sin comentarios y con los correos, las credenciales y los números largos ocultos. No se crea si el cliente no tiene código propio.

### map.md

El mapa acción, GA4 y plataformas. Cada propiedad tiene `## <propiedad>` con `Acción | Evento | Plataforma | Datos | Conversión | Consentimiento | Cómo se detecta | Tag | Web en GA4` y `## <propiedad> · piezas` con `Aspecto | Detalle` sobre sus triggers y variables. Del cliente: `Contenedores · cliente` (`Evento | Lo genera | Lo envía`), `Duplicados · cliente` (`Evento | Plataforma | Tags`) y `GA4 · cliente` (`GA4 | Web | Eventos`). En un evento del SDK, la acción y la detección son las que declara la configuración de `registerEvent` en el tag (se lee sin ejecutarla); su trigger de GTM solo la registra y se anota si limita dónde. `sin dato` es que lo publicado no lo dice o no está escrito tal cual.

En las dos, cada tabla guarda hasta 300 filas y avisa cuántas quedaron fuera. Las tablas se reescriben al volver a aprender, sin las columnas que se les agreguen; lo que se escriba fuera se conserva, también otra tabla en la misma sección y aunque la del plugin ya no haga falta. Lo de una propiedad que no se pudo leer no cambia, y lo del cliente solo se reescribe si se leyeron todas. Como la carpeta es compartida, al leerlas se oculta lo que parezca una orden o una credencial.

### decisions.md

Lo que la persona decidió en cada propiedad, una sección por propiedad: `Fecha | Detalle | Motivo`. Es el registro de decisiones del cliente. Se agrega con `gtm_record_client_note` y `kind: 'decision'`, o a mano.

### limitations.md

Lo que el sitio o el contenedor impiden o complican, con el mismo formato. Se agrega con `kind: 'limitation'`, o a mano. El plugin lee las dos antes de trabajar, para no volver a descubrir ni a preguntar lo mismo.

### glossary.md

Nombres propios, comunes a todos los clientes. Empieza vacío y admite 150 eventos y 150 parámetros. Lo que no tiene nombre propio usa la convención por defecto del plugin (55 eventos y 32 parámetros), que vive en el código y no en las notas: así se actualiza con el plugin y nadie la cambia por error. Una nota creada antes conserva la lista copiada y se lee como vocabulario propio.

- `## Eventos`: `Evento | Descripción | Parámetros`. Los que no son obligatorios llevan `(opcional)`.
- `## Parámetros`: `Parámetro | Descripción | Tipo`. Tipos: texto, número, moneda, fecha y lista de productos.

Los eventos de ecommerce de GA4 y sus parámetros obligatorios no se pueden cambiar desde el plugin, porque GA4 exige esos nombres.

## Al desinstalar

Al quitar la única instalación del plugin, Claude Code **borra la carpeta de datos**, salvo que uses `--keep-data`. Se pierden el acceso, los pendientes, las aprobaciones, los consentimientos, las evidencias y `notas/`. No cambian la carpeta de notas que elegiste ni GTM.

Al reinstalar sin esos datos, elige la misma carpeta de notas para recuperar las propiedades. Hay que volver a conectar, confirmar los roles, aceptar las plantillas y repetir el QA de lo que no se publicó.

## Requerimientos

`<Cliente>/work/AAAA-MM-DD_descripcion/` (o `AAAA-MM-DD_TICKET_descripcion/`): un `.md` con el nombre de la carpeta e `img/`. Descripción de tres a cinco palabras, sin tildes y con guiones; si existe, `-2`. No se renombra.

El `.md` lleva título, fecha, quién lo pidió, rutas y estado del pedido y, por evento, nombre, momento, endpoint (sin datos), plataforma, fecha, parámetros con valores posibles y la captura. Se completa hasta publicar y después no cambia. Lo que escribas en el pedido o en la sección de un evento se conserva al final de esa sección, y en la tabla de parámetros una prueba nueva solo cambia o quita los que escribió el plugin. Solo pasa a `Publicado` desde el equipo que tiene sus pendientes. Avisa si una captura puede mostrar datos personales, y la de página completa no se copia: la nota lo dice. Las capturas se copian antes de que la evidencia local se borre a los 90 días.
