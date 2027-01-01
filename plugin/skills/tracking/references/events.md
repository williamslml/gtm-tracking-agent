# Eventos y parámetros

## Índice

- Elegir el evento
- Qué vale la pena medir
- Elegir los parámetros
- Ecommerce
- Recorrido de un evento con el SDK
- Cómo llega a GA4
- Si el evento ya existe
- Duplicados

## Elegir el evento

1. Busca el nombre en este orden y usa el primero que represente la acción:
   1. El que dio la persona.
   2. Las convenciones del cliente, que trae `gtm_get_client_context`: primero sus correcciones; después los eventos, el estilo de nombres y las reglas de la propiedad; y las reglas de `common`, que son de todo el cliente y valen aunque tenga eventos propios. Sin eventos propios, sigue lo común. Las `previousRules` solo orientan donde nada de lo anterior dice otra cosa.
   3. Su vocabulario propio, en `events` de `gtm_get_knowledge`.
   4. La convención por defecto del plugin, en `defaults` de `gtm_get_knowledge` y en [generated/default-events.md](generated/default-events.md). Un clic en un botón es `button_click` con `section`, `sub_section` y `option`, no un nombre nuevo por botón.

   Crea un nombre nuevo solo si nada encaja. Sigue el estilo del cliente si tiene uno, y si no, el de la convención por defecto. Dilo al final y guárdalo con `gtm_save_knowledge_event` para que se reutilice.

2. Sin convención del cliente, nombra en snake_case, en presente y por la acción: `plan_select`, no `clic_boton_azul`.
3. Un evento describe una acción y los parámetros la detallan. Para saber qué producto se compró, usa un `purchase` con `item_id`, nunca un evento por producto.
4. Si el pedido describe una secuencia («cuando intenta registrarse y cuando lo logra»), son dos eventos. No los mezcles.
5. Un clic en «Enviar» no es un envío logrado. Si importa el resultado, busca la señal real: la página de gracias, el mensaje de éxito, la respuesta del servidor o el dato que el sitio actualiza. Las jugadas están en [signals.md](signals.md).

## Qué vale la pena medir

Cuando la persona no dice qué acciones, entra lo que sirve para saber si alguien avanza, convierte o se traba: lo que lo acerca a lo que el sitio busca, lo que lo logra y lo que lo frena o falla. Juzga cada acción por la pregunta que respondería y por lo que se haría con la respuesta, no por el tipo de elemento ni por el rubro.

- Las opciones de una misma acción son valores de un parámetro, no eventos aparte.
- Lo decorativo, y la navegación que no dice nada sobre avanzar o trabarse, queda fuera.
- Lo que la plataforma ya mide sola no se repite.
- Lo descartado se muestra con su motivo, para que se pueda rescatar.
- Las prioridades que la persona dijo y las del cliente valen sobre este filtro.

## Elegir los parámetros

- Agrega solo los que ayudan a responder lo que la persona quiere saber. Que un dato esté disponible no es motivo para enviarlo.
- Reutiliza los nombres con el mismo orden que los eventos: los del cliente, los de Knowledge y los de la convención por defecto. Respeta cuáles son opcionales.
- Cada dato sale de una fuente real de la página. Si no existe, el sitio tiene que agregarlo: dilo como pendiente y no lo rellenes con otra cosa.
- En la convención por defecto, `section` es el nombre de la sección o página en palabras. En la página de inicio es siempre `home`.
- Nunca envíes datos personales. El SDK convierte `user_id` en un código con SHA-256, pero no los demás campos.

**Fuente más confiable**, en este orden:

1. Lo que dice el elemento: atributo `data-*`, valor, enlace, imagen o texto. Un atributo propio gana al texto visible, que cambia con el idioma y el diseño.
2. Lo que guarda el sitio: `localStorage`, `sessionStorage` o cookies.
3. La dirección de la página.
4. Lo que viaja por la red: mensajes entre ventanas, y pedidos y respuestas del servidor.

Los valores exactos de cada fuente están en [event-config.md](event-config.md).

## Ecommerce

- Producto, lista, carrito, pago, compra, reembolso y promociones usan los eventos y nombres de ecommerce de GA4. No inventes equivalentes.
- `value` va siempre con `currency`. `purchase` y `refund` llevan `transaction_id`, que evita contar dos veces la misma compra.
- Los productos van como lista (`items`). En el SDK son los parámetros con `paramType: 'item'`.
- Una compra se mide cuando se confirma, no al hacer clic en pagar. Revisa que recargar la confirmación no la cuente otra vez.

## Recorrido de un evento con el SDK

El sitio carga el SDK una vez. Cada evento es un tag de Custom HTML que solo registra una configuración, y el SDK se ocupa de escuchar, leer los datos y enviarlos a la capa de datos.

1. Confirma que la propiedad admite `sdk` y es constructora ([containers.md](containers.md)). Llama a `gtm_get_sdk_status`. Si el contenedor o el sitio ya cargan el SDK, usa ese. Si falta, pregunta cuál quiere usar ([containers.md](containers.md)) e instala el del plugin con `gtm_ensure_tracking_sdk_installed` solo si lo elige. Si no se puede instalar, sigue su mensaje: suele quedar la opción nativa.
2. Arma la configuración con [event-config.md](event-config.md) y pruébala con `browser_preview_event_config`. Si no pasa, corrige y repite. No crees el tag con una configuración que falló. La única excepción es un sitio que bloquea la prueba.
3. Crea el tag del evento con `gtm_create_tag`, de tipo `html`:

   ```html
   <script>
   (function () {
     window.tracker.registerEvent({ /* configuración */ });
   })();
   </script>
   ```

   No agregues escuchas, esperas ni `dataLayer.push`. Lo que no se pueda expresar en la configuración es una limitación que se explica.

4. Activa ese tag en Page View, en todas las páginas del alcance. Nunca en Initialization, que es donde se carga el SDK.
5. Regístralo para el QA con `gtm_register_pending_item` ([testing.md](testing.md)).
6. Crea o reutiliza el tag que envía el evento a su plataforma, y regístralo también. Un evento que nadie recibe no está terminado, salvo que la persona haya pedido solo eso.

## Cómo llega a GA4

GA4 usa tags globales, no uno por evento. Hay como máximo dos por propiedad:

| Tag                        | Trigger                    | Condición de `customEventFilter`                         |
| -------------------------- | -------------------------- | -------------------------------------------------------- |
| `GA4 - Custom - Global`    | `Global - custom.track`    | `{ variable: '_event', equalsValue: 'custom.track' }`    |
| `GA4 - Ecommerce - Global` | `Global - ecommerce.track` | `{ variable: '_event', equalsValue: 'ecommerce.track' }` |

- Busca primero si existen. Si están, agrega solo la variable y el parámetro que falten.
- El nombre del evento sale de `{{DataLayer - event_name}}`, una variable de capa de datos con `name: 'event_name'`.
- Cada dato usa una variable `DataLayer - <parámetro>` con `name: 'event_data.<parámetro>'`. Hay una por parámetro, compartida entre eventos.
- `_event` ya existe en GTM. No lo crees ni lo busques.
- Los datos de ecommerce viajan en `ecommerce`, fuera de `event_data`. En el tag de ecommerce activa `sendEcommerceData` para que GA4 los lea.
- Crea un tag para un solo evento únicamente si la persona lo pide. Su trigger se llama `Custom.track - <evento>` o `Ecommerce.track - <evento>`, y suma la condición `{ variable: 'DataLayer - event_name', equalsValue: '<evento>' }`.

Las demás plataformas llevan un tag por evento con esa misma condición. Mira [platforms.md](platforms.md).

## Si el evento ya existe

Si la persona dice qué trigger o evento usar, o el sitio ya lo envía por su cuenta, no lo construyas de nuevo. Crea solo el tag que lo recibe. Necesitas saber en qué página ocurre para probarlo: si no lo dijo, pregúntalo. En esa prueba, `expectedEvent` es el nombre tal como lo envía el sitio.

Para sumar otra plataforma a un evento que ya se mide, agrega solo el tag de esa plataforma.

## Duplicados

Dos envíos son duplicados solo si la misma acción llega dos veces al mismo destino: mismo nombre, mismos valores y mismas condiciones. Antes de crear o de corregir uno, compara todo eso.

- El mismo nombre de evento con otro valor de parámetro no es duplicado: es la forma normal de distinguir botones, planes o secciones.
- Tampoco lo es el mismo evento en otra ruta. Dos rutas pueden tener el DOM igual y un contenido distinto: confirma en cada una qué elemento es y qué dice antes de juntarlas o separarlas.
- Varios elementos que llevan a la misma acción son un solo evento, con un solo trigger y un solo tag, y un dato que dice desde cuál fue. No hagas un tag por botón.
- A veces basta sumar el selector o la ruta nueva al trigger de un tag que ya existe, en vez de crear otro. Antes mira con `gtm_check_impact` qué más usa ese trigger: si lo comparten otros tags, crea uno propio.
- Si el mapa del cliente trae un posible duplicado, compruébalo en el sitio antes de pausar algo.
