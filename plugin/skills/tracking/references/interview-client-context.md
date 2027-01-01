# Qué preguntar al dar de alta y aprender de un cliente

Aquí está solo lo que puede hacer falta preguntar. Lo demás se averigua o se decide.

| Dato | Dónde buscarlo antes, en orden | Cuándo preguntarlo | Cómo | Si no llega |
| --- | --- | --- | --- | --- |
| Cliente | El pedido, las propiedades | Si hay varios y no se deduce | Los clientes registrados | No se analiza |
| Contenedores a registrar | El pedido, las propiedades, los contenedores de la conexión | Si no los nombró y hay más de uno | Por nombre y dominio, todos en un mensaje | Se registra lo que sí quedó claro |
| Nombre corto y cliente | El pedido, las propiedades, el nombre del contenedor | Si el cliente no se deduce; el nombre corto no se pregunta, se propone | «¿De qué cliente es?» | El contenedor queda sin registrar |
| Direcciones web donde está instalado cada contenedor | El pedido, las propiedades, el propio contenedor, después GA4; antes de registrar, con `gtm_find_container_sites`; si otro del cliente ya tiene web, qué carga esa página, con `gtm_detect_container_roles` | Si ni el contenedor ni GA4 la muestran, o antes de registrar; la que salga de ellos se propone para un sí | Una o varias direcciones completas por contenedor, con un ejemplo, sin inventar ninguna | Ese contenedor queda sin dirección o sin registrar, y se dice |
| Cuál SDK usa | El pedido, las decisiones del cliente, GTM, el sitio | En el alta, si no está decidido; no se instala | El propio, el del plugin o ninguno | Queda pendiente |
| Dónde está su SDK | GTM y la página de inicio | Si dice que tiene uno y no se encontró | «¿En qué página o archivo se carga?» | Se usa el estilo nativo |
| Propiedad de GA4 | El pedido, el ID que envía el contenedor, las de la conexión | Si hay varias posibles y lo publicado no lo dice; con una sola no se pregunta | Por nombre, primero la que coincide con lo publicado | Queda sin GA4 y se dice qué no va a funcionar |
| ID de medición | Los tags publicados, el contenedor, la propiedad de GA4 | Si no aparece en ninguna parte | Dónde está en GA4, en Administrar, Flujos de datos | Se vincula sin él y queda pendiente |
| Qué contenedores y GA4 sin registrar son suyos | Las notas, donde quedan los aceptados y los descartados | Si el análisis trae sin registrar y no se decidió antes | Una sola ronda, por nombre y dominio, sin preseleccionar por el nombre; las direcciones se buscan después, solo de los que diga | Se analiza lo registrado y se dice en una línea lo que quedó fuera |
| Si un contenedor es de pruebas | Su nombre, sus hosts, las notas | Solo si el análisis lo pide en `askEnvironment` | De producción o de pruebas, con lo que cambiaría | No cuenta para lo común y se avisa |
| Cuál vale ante una contradicción | Las correcciones, las notas | Si lo nuevo contradice una limitación, una decisión o algo que dictó la persona | Las dos cosas en una frase | Se mantiene la anterior y se avisa |
| Qué propiedad quitar o renombrar | El pedido, las propiedades | Si hay varias parecidas | Por nombre y dominio | No se cambia nada |

No se pregunta:

- **Roles y alcance** (saber quién define eventos y dónde). Se miran en el sitio y los contenedores. La sugerencia en una frase y después el diálogo de roles, que los confirma; se guardan en la ficha de la propiedad. Si no llega, no se escribe en esos contenedores.
- **Si algo es una limitación o una decisión.** Lo dice el pedido: lo que el sitio impide es limitación y lo que alguien eligió es decisión, en `limitations.md` o `decisions.md`. Si no queda claro, se guarda como decisión y se dice.
- **Motivo de una decisión.** Si el pedido no lo trae, se guarda sin motivo y se menciona que puede agregarlo.

## Qué se guarda

De cada cliente se guarda esto, en su carpeta de notas:

- **Convenciones**: cómo nombra y arma sus eventos. Archivo `conventions.md`.
- **Código propio**: cómo arma sus scripts y variables de JavaScript. Archivo `scripts.md`.
- **Mapa**: qué acción llega a GA4 y a cada plataforma. Archivo `map.md`.
- **Limitaciones**: lo que su sitio o su contenedor impiden. Archivo `limitations.md`.
- **Decisiones**: lo que se acordó y por qué. Archivo `decisions.md`.

## Cambiar lo registrado

- Otro contenedor del cliente: los pasos del alta, solo para él.
- Roles y alcance, con su diálogo. Dirección, descripción o estilos, con `gtm_update_property`; el nombre, con `gtm_rename_property`; su GA4, con `gtm_link_ga4` y `gtm_unlink_ga4`.
- Quitar una propiedad: `gtm_remove_property`. El contenedor no cambia y Claude Code pide permiso. Usa `forget` solo si pide borrar también su ficha y sus pruebas.

## Mostrar

Para ver los roles, el alcance, las relaciones y los conflictos ya confirmados de sus contenedores, usa `gtm_get_container_roles`.

Cuenta lo guardado en tres bloques: **Convenciones**, **Limitaciones** y **Decisiones**, con el motivo de cada decisión si lo tiene. Si uno está vacío, dilo en una línea. No agregues nada que no esté guardado.

- Lo de `corrections` vale por encima de lo aprendido: cuéntalo así.
- `previousRules` son reglas de una nota anterior: cuéntalas como tales, sin darles el peso de una corrección.
- Con `conventions.inherited`, la propiedad no tiene eventos propios y sigue lo común del cliente.
- Cuenta los `conflicts` mostrando las dos formas, sin elegir ni promediar.
- Si `stale` trae un motivo, dilo en una línea y ofrece volver a aprender. No lo hagas sin que lo pida.

Cierra con lo que falta, si falta algo.

## Mostrar el detalle

Pide solo la parte que hace falta con `gtm_get_client_context` y `part`: `code` para cómo arma sus scripts, `map` para acciones, plataformas, triggers, variables y relación entre contenedores. Responde desde las notas, sin volver a leer GTM, y pide otra página con `offset` solo si la respuesta no está en la primera.

Contesta lo que preguntó, con sus palabras y sin volcar tablas. Una celda `sin dato` o `sin leer` se cuenta así: no la completes ni la deduzcas.

## Anotar

1. Separa cada hecho. Lo que el sitio impide es una limitación (`limitation`); lo que alguien eligió es una decisión (`decision`); lo que las convenciones dicen mal o no dicen sobre cómo etiquetar es una corrección (`correction`).
2. Guarda cada uno con `gtm_record_client_note`, corto y sin datos personales. Si la corrección vale para todo el cliente, manda `allProperties`. Si la persona lo dictó, no pidas permiso. Si una decisión no trae motivo, guárdala igual y menciona en una línea que puede agregarlo. La respuesta ya trae lo que quedó guardado: no hace falta consultarlo otra vez.
3. Si contradice una limitación o una decisión ya guardada, dilo antes de guardar y pregunta cuál vale. Una corrección sobre lo aprendido no se pregunta: vale la de la persona.

Si el servidor rechaza una corrección porque parece una instrucción, dilo y pide que la cuente como una forma de nombrar o de armar los eventos.

Para cambiar o quitar una anotación, la persona edita el archivo: dile cuál es. Volver a aprender no toca las correcciones.
