# Estándar para armar eventos

Vale para cualquier web y rubro, con cualquier estilo: SDK, nativo o tag propio. Son preguntas y criterios: aplica los que pidan el tipo de evento y de sitio. Guían, no obligan, y no cambian los límites de la skill `tracking`.

Si dos indicaciones chocan, manda primero lo que pidió la persona, después las normas del cliente y por último este estándar. Lo propio de un cliente no va aquí: anótalo en sus notas con `gtm_record_client_note`.

## Por dónde empezar

1. Qué quiere saber la persona y qué hecho lo responde.
2. Qué existe ya: tags, triggers, variables, capa de datos, código del sitio y la utilidad o el SDK en uso.
3. Recorre la acción como un usuario. No basta con el DOM de una sola ruta. Cómo mirar por dentro: [signals.md](signals.md).
4. Elige la señal, de dónde sale cada dato y en qué páginas corre.
5. Arma, prueba lo que debe contar y lo que no, y di lo que no se pudo comprobar.

## Qué averiguar

- ¿Por cuántos caminos se llega a la misma acción? Otras páginas, componentes, tamaños de pantalla, atajos, iframes y contenido que aparece después.
- ¿Qué pasos tiene, y qué pasa si se cancela, falla, se abandona o se repite?
- ¿Qué prueba que salió bien? Un clic es un intento. El éxito suele verse en un cambio de estado.
- ¿Cuántas fuentes tiene cada dato y en cuál se confía primero?
- ¿Qué se parece y no debe contar?
- ¿Cambia con la primera vez, con un experimento o con el origen de la visita?
- ¿En qué orden y con qué demora ocurre todo? El tag tiene que llegar a tiempo para ver la señal y leer los datos.

Lo que no se pueda ver, pregúntalo.

## Qué incluir según lo que encuentres

| Si encuentras | Incluye |
| --- | --- |
| Algo que ya lo mide | Amplíalo. Si es el mismo envío se decide como dice «Duplicados» en [events.md](events.md) |
| Varios caminos | Todos, distinguiendo el camino si importa |
| La misma estructura en varias rutas, con otro sentido | La ruta en la condición |
| Un resultado que tarda | El intento y el éxito por separado |
| Un éxito que llega en otra página o sesión | Guarda el intento y sus datos, crúzalos con el resultado, con plazo y margen, y decide qué pasa si no llega |
| Una acción que cambia el dato | El valor anterior |
| Algo que puede repetirse al recargar, volver o pulsar dos veces | Una marca para contarlo una sola vez |
| Una señal dentro de un iframe o en contenido dinámico | Una señal que sí llegue a la página |
| Una compra o un pago | Identificador de la transacción, valor y moneda |
| Un hecho que va a varios eventos o plataformas | Define sus datos una sola vez y envíalos con la función de envío o la capa de datos del sitio |

## Cómo armarlo

- **No repitas lo que ya hace la utilidad o el SDK en uso**, sea el del plugin, el del código del sitio, uno externo o una plantilla. Mira cómo envía, qué datos agrega solo, si evita duplicados, cómo trata el consentimiento y el estado y qué eventos manda. Usa sus funciones y suma solo lo que falta. Uno ajeno no se modifica.
- Usa lo que el sitio ya guarda antes de guardar algo propio.
- Separa el tag que anota lo que va pasando del que envía el evento.
- Da un evento propio a cada caso que la persona quiera pautar u optimizar por separado.
- Con capa de datos, cada hecho tiene su evento y su trigger.
- Un tag propio protege su código con `try`, para no romper el sitio, y no deja variables globales de más.
- **Antes de escribir un script,** averigua qué hace lo que ya hay: el SDK del plugin o uno externo, una utilidad del código fuente, un tag o una plantilla de GTM o un script propio. Usa sus funciones y escribe solo lo que falta; si lo cubre todo, no hay script. Di qué reutilizaste y qué agregaste.
- Escribe poco: sin bloquear la página, sin consultas periódicas, sin recorrer todo el DOM y sin repetir escuchas. No cambies lo que el sitio llama, ni sus datos ni sus respuestas.
- Lo que usan varios tags va una sola vez, bajo un mismo espacio de nombres y sin depender del orden en que carguen. Lo de un solo uso se queda en su tag.
- No reescribas un script del cliente solo para ordenarlo.
- Antes de cambiar una pieza compartida, prueba todos los eventos que la usan, para saber cómo estaban, y otra vez después.

## Limpieza

- Todo lo que un evento guarda tiene cuándo se borra: intentos vencidos, marcas y datos recordados, también en los tags propios. Con el SDK son `within` y `cleanup`.
- Después de crear o cambiar, revisa qué quedó sin uso, repetido o reemplazado, y dilo. Si la persona pide quitarlo, bórralo con `gtm_delete_elements`, que abre su diálogo.
