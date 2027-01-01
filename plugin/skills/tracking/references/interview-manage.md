# Qué preguntar al crear o cambiar

Aquí está solo lo que puede hacer falta preguntar. Lo demás se averigua o se decide.

| Dato | Dónde buscarlo antes, en orden | Cuándo preguntarlo | Cómo | Si no llega |
| --- | --- | --- | --- | --- |
| Qué medir, cambiar o quitar, y dónde | El pedido, la conversación y, para medir un sitio o unas rutas, su inventario | Si no hay pedido | «¿Qué quieres medir y en qué sitio?»; con un alcance, la propuesta por ruta con lo recomendado marcado | No se escribe nada |
| En qué rutas medir | El pedido | Si pide medir un sitio sin decir rutas ni qué medir; si se deducen, como «mide /planes» o «descubre tú», no | «¿En qué rutas lo mido? Pásame las que te interesan, por ejemplo /planes y /contacto, o responde «descubre tú»» | No se recorre |
| Propiedad | El pedido, la dirección, las propiedades | Si el sitio o el nombre no la definen | Por nombre y dominio | No se escribe |
| Ruta de una página que nombró | El pedido, los enlaces del sitio, el catálogo | Si no aparece en el sitio o hay dos posibles | Las que encontraste, o la dirección o la ruta con un ejemplo | No se crea esa parte |
| Alcance de un componente repetido | El pedido, el sitio | Si no hay pistas de si es una instancia, una página o todas | Las tres opciones con lo que medirían | Solo la instancia que describió, y se dice |
| Alias de la plataforma | El pedido, las conexiones | Si hay varias de la misma y no se deduce | Los alias con su plataforma | Se hace todo menos ese envío |
| Cuál SDK usar | El pedido, las decisiones del cliente, GTM, el sitio | Solo si el evento necesita el SDK y no está decidido: si alcanza con tags nativos, se usan y se dice | El propio, el del plugin o ninguno, con la recomendación | Se usa el estilo nativo si alcanza; si no, queda pendiente |
| Cuál de dos elementos parecidos | El sitio, el contenedor | Si las palabras de la persona no lo distinguen | Por dónde está en la página, primero el más visible | No se crea ni se borra esa parte |
| Qué significa que ocurrió | El sitio, al observarlo | Si hay dos lecturas que dan resultados distintos | El intento o el resultado, con su consecuencia | No se escribe y queda pendiente |
| ID de una plataforma sin conectar | El pedido, lo publicado | Si pide esa plataforma y falta | El ID, con dónde se ve | Se hace todo menos ese envío |
| Cuál ID vale si cambia uno en uso | Lo publicado, la conexión | Si el nuevo reemplaza a uno que hoy recibe datos, aunque lo haya pedido | El actual y el nuevo en una frase, y que el actual dejaría de recibir | No se cambia |
| Ejemplo de lo que envía su SDK | Las notas del cliente, la capa de datos del sitio | Si no se puede ver en el sitio | El nombre y los datos de un envío, sin datos personales | Se ofrece un trigger nativo o queda pendiente |
| Datos y página de prueba | El pedido, las decisiones del cliente | Si es una prueba con efectos | Con lo demás ya hecho, porque crear no lo espera: la página y datos ficticios propuestos, todo junto y en el mismo mensaje que cualquier otra duda | Se crea, no se prueba y queda pendiente |
| Permiso para apagar algo no pedido | Qué afecta el cambio | Si algo que hoy mide dejaría de hacerlo, o cambia un nombre que otros escuchan o que se vigila | Qué se apaga, con sus nombres | No se hace ese cambio |
| Un archivo de implementación en un formato que se pueda leer | La ruta o el enlace del pedido, lo adjunto a la conversación, los conectores disponibles | Si no se puede abrir o falta una parte | Qué no se leyó y que lo exporten a CSV o PDF | Se implementa lo leído y se dice qué falta |
| Datos que faltan o se contradicen en filas del archivo | El resto del archivo, sus imágenes, lo publicado, las notas, el sitio | Si elegir mal cambia lo que se crea | Un solo mensaje, con la fila y la duda de cada una | Esas filas quedan como falta un dato y las demás se hacen |
| Conservar otra dirección del SDK o migrar | Las decisiones del cliente | Si carga desde otra dirección | Conservarla (recomendado) o pasar a jsDelivr | Se conserva como está |
| Cuál copia del SDK queda | Lo publicado: cuál dispara | Si hay más de una y no se deduce | Las copias por nombre, primero la recomendada | No se pausa ninguna y se avisa |
| Plataformas en uso que no se reconocen | Las sugerencias, los tags publicados | Si un ID sale de una variable y puede faltar alguna | Las reconocidas, y si usa otra | Se sigue con las reconocidas y se dice |

## No se pregunta

- Los nombres del evento y sus datos: pedido, convenciones y correcciones, Knowledge y la convención por defecto, que se dice si se usa. Solo se pregunta un conflicto de nombres heredado que afecte a lo que se va a crear.
- Las plataformas del evento: GA4 si está conectado, y se dice al final.
- El permiso para abrir una dirección del archivo: el navegador abre su diálogo. Si no se abre, la fila se resuelve sin ella o queda pendiente.
