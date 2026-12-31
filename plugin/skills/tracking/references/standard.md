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
- ¿Qué se parece y no debe contar? ¿Es un elemento único o un patrón repetido? Un componente repetido se mide con un solo seguimiento y datos variables, no con uno por elemento.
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

## Código propio

- **Todo JavaScript para GTM es ES5 estricto,** el de cualquier `<script>` de un HTML personalizado y el de las variables de JavaScript personalizado, o no se puede publicar: `var` y `function`, texto unido con `+`, `for` con índice. Nada de ES2015 o posterior (`const`, `let`, `=>`, comillas invertidas, `class`, `...`, `?.`, `??`, `async`, ni métodos como `includes` u `Object.assign`), sin `<script type="module">` ni otro `type` para esquivar la regla. Vale aunque el código del cliente esté escrito de otra forma. No agregues `"use strict"`.
- **El script de un tag solo hace la lógica; cuándo se ejecuta lo decide su trigger.** No esperes ni escuches dentro del código lo que un trigger de GTM ya puede detectar, aunque el código del cliente lo haga. Si ninguno puede, como con un mensaje de un iframe, el tag pone solo esa escucha.

## Las notas del cliente

`gtm_get_client_context` trae sus convenciones, limitaciones y decisiones:

- `corrections` es lo que dictó la persona y vale por encima de lo aprendido.
- Con `conventions.inherited`, la propiedad no tiene eventos propios y sigue lo común del cliente. Con eventos propios gana lo suyo, aunque otra propiedad lo haga distinto. Un `conflicts` se pregunta solo si vas a nombrar algo afectado y la propiedad no tiene su propia forma ni una corrección.
- Si `stale` trae un motivo, dilo una sola vez, en una línea en **Avisos**, y sigue con el pedido.
- `learned` resume cómo arma su código y cuántos envíos tiene el mapa. **Antes de escribir un script o una variable de JavaScript,** pide `part: 'code'` y hazlo a su manera: misma organización, misma forma de leer, de cargar y de evitar duplicados, sin copiar lo de `No copiar`. **Antes de crear, cambiar o quitar un envío,** pide `part: 'map'` y mira quién lo genera, quién lo envía y a qué plataformas llega.
- Lo aprendido no baja la exigencia: el HTML personalizado sigue pasando por el validador y sin datos personales.

Al anotar con `gtm_record_client_note`:

- `limitation` es lo que el sitio impide y va a repetirse: que bloquea la prueba automática, que el menú del teléfono es otro componente o que su política de contenido no deja cargar jsDelivr.
- `decision` lleva su motivo: que no se mide cierto formulario o que solo se usa el estilo nativo.
- `correction` lleva `allProperties` si vale para todas sus propiedades.
- No anotes lo que vale solo para esta conversación. Si una anotación ya no es cierta, dilo: la persona la corrige en `limitations.md`, en `decisions.md` o en `conventions.md`.

## Limpieza

- Todo lo que un evento guarda tiene cuándo se borra: intentos vencidos, marcas y datos recordados, también en los tags propios. Con el SDK son `within` y `cleanup`.
- Después de crear o cambiar, revisa qué quedó sin uso, repetido o reemplazado, y dilo. Si la persona pide quitarlo, bórralo con `gtm_delete_elements`, que abre su diálogo.
