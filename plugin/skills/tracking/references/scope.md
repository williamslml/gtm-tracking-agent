# Elemento y alcance

## Encontrar el elemento

La persona describe lo que ve («el botón Comprar»), no el elemento técnico. Puede ser un botón, un enlace o un contenedor con varios hijos. Identifica el que recibe la interacción.

1. Llama a `browser_find_element` con la página y la descripción completa: texto, sección, posición y lo que lo rodea. Nunca escribas un selector de memoria.
2. Si nombró una página sin dar su ruta («la de contacto»), búscala en los enlaces del sitio, en lo publicado y en las notas. Pídela solo si no aparece o hay dos posibles. No la adivines.
3. Mira primero la sección y después el elemento. Cada candidato trae `section`, con su bloque y lo que contiene. Dos botones con el mismo texto se distinguen por ahí.
4. La herramienta entiende posiciones simples (header, footer, izquierda, centro, derecha). Para «el segundo», «debajo de» o «al lado de», razona con los textos y las secciones que devolvió. Si no alcanza, usa `browser_screenshot`.
5. Di qué tipo de elemento es si no es un botón o un enlace: «campo de correo», «lista de país», «formulario de contacto». Sin eso, los campos y formularios no se buscan.
6. Si la sección dice que está dentro de un componente web, el selector toma el componente entero y el evento saldría con cualquier clic en él. Avísalo y pide un atributo o un evento propio al equipo del sitio.
7. Si no hay un resultado claro, no elijas. Muestra la captura o pide un detalle que la persona pueda ver.
8. Si devuelve `blocked`, no lo repitas en ese sitio. Sigue [blocked.md](blocked.md).

## Elegir el selector

Usa el que devolvió la herramienta. Si hay varias opciones, prefiere en este orden: ID estable, atributo propio (`data-*` o semántico), combinación de atributos, estructura del componente, clases estables, sección más elemento, texto más contexto y posición. El número de hijo (`nth-child`) es el último recurso.

Evita lo decorativo, como colores, tamaños o clases generadas. El diseño, los textos y los precios cambian sin que cambie la función.

Comprueba que:

- identifica el elemento pedido y está en la sección correcta;
- no atrapa otros parecidos, por ejemplo todos los botones «Comprar» del sitio;
- no deja fuera instancias equivalentes por ser demasiado específico;
- va a seguir sirviendo después de un cambio menor de diseño.

Las clases generadas, como `Card_title__x7Kp2`, cambian en cada publicación del sitio. Usa su prefijo estable, `[class*="Card_title"]`. Más formas de elegir un selector que resista están en [signals.md](signals.md).

## Uno o un patrón

- «Todos», «cada», «cualquier» o el nombre de un componente (tarjeta, producto, menú, banner, modal) indican un patrón. Usa `mode: 'pattern'` y confirma cuántos hay.
- El selector cubre todas las instancias por lo que comparten, no solo la primera.
- Haz un solo seguimiento para el componente. Lo que cambia en cada instancia (producto, precio, texto) va como parámetro.
- Si el mismo componente está en varias páginas, decide con lo que dijo la persona si habla de una instancia, de una página o del componente. Pregunta solo si no hay pistas.
- No conviertas «el botón Cotizar de /seguros» en todos los botones Cotizar, ni limites a uno lo que se pidió para todos.

## En qué páginas se mide

El alcance sale de las páginas que dio la persona, no de dónde podría ocurrir el evento.

| Lo que dijo | Alcance |
| --- | --- |
| Una página o una ruta | Solo esa ruta, con igualdad |
| Una página como ejemplo de un tipo («las fichas de producto») | La parte común de la ruta: contiene o expresión regular |
| Varias páginas | Solo esas: una condición que las cubra a todas, sin volverse global |
| «Todo el sitio», «todas las páginas» | Sin condición de página |
| Nada sobre la página, elemento de una sola página | La página donde lo encontraste. Dilo en la respuesta |
| Nada sobre la página, componente compartido | El menú de navegación se mide en todo el sitio. Para los demás (header, footer), elige según lo que muestre el sitio y dilo al final |

- Usa expresión regular solo si la ruta lo exige, por ejemplo con barra final opcional.
- Varias condiciones en `filter` se cumplen todas a la vez. Para «esta ruta o aquella» usa una sola condición `matchRegex`, no varias `equals`.
- En GTM la condición compara `{{Page Path}}` si dio una ruta, o `{{Page URL}}` si importa la dirección completa. En el SDK, `pageFilter` compara siempre la ruta, sin dominio.
- Un seguimiento nuevo no se vuelve global porque el evento pueda ocurrir en otras páginas.
- En una propiedad con alcance limitado, la página tiene que estar dentro de él. Mira [containers.md](containers.md).

## Excepciones y condiciones

- Lo específico manda sobre lo general y se acumula. «Todos los Comprar» y después «menos el del footer» son todos menos ese.
- Una excepción tiene que quedar en el seguimiento: en el selector (`:not(...)`), en una condición o en un trigger aparte. Revísalas todas antes de terminar.
- Si depende de varias condiciones («el botón del producto X, solo con la sesión iniciada»), aplícalas todas juntas. Si una no se puede detectar en la página, dilo.

## Sitios que navegan sin recargar

Un cambio de dirección no siempre recarga la página. En esos sitios una vista de página normal solo cuenta la primera. Usa `spa: true` en el SDK o el trigger `historyChange` en nativo. Algunos sitios cambian la dirección al filtrar o buscar, y cada cambio contaría como una vista: acota el alcance.

## Computadora y teléfono

La misma página puede mostrar elementos distintos según la pantalla. Las herramientas abren el sitio con tamaño de computadora. `browser_observe_page` y `qaSpec` aceptan `viewport: 'mobile'` para hacerlo como teléfono: emula pantalla, táctil y agente de usuario, aunque no es un dispositivo real. Si la persona quiere medir en los dos:

- busca un selector basado en algo común a ambas versiones;
- si el menú o el botón del teléfono es otro elemento, búscalo en el inventario o pide su descripción, y créale su condición;
- prueba también el teléfono con `viewport`, y di que se probó con un teléfono emulado, no en un dispositivo. Si no se pudo, dilo y explica cómo comprobarlo con la vista previa de GTM.

Si pidió solo una de las dos, deja la otra fuera de forma explícita.
