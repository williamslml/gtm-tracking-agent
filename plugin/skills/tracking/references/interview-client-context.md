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
