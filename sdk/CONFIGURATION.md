# Configuración de un evento del SDK

Es el objeto que recibe `window.tracker.registerEvent(...)`.

```js
{
  id: 'cta_cotizar_hero',
  name: 'cta_click',
  eventType: 'custom',
  trigger: 'click',
  selector: '[data-cta="cotizar"]',
  filters: { pageFilter: { enabled: true, paths: ['/seguros'], matchType: 'exact' } },
  parameters: [
    { key: 'section', source: 'fixed', value: 'hero' },
    { key: 'option', source: 'innerText' }
  ]
}
```

## Campos

| Campo | Uso |
| --- | --- |
| `id` | Obligatorio y único en el sitio. Regístralo una sola vez por página: repetirlo reemplaza los clics, pero duplica las vistas, los mensajes y las demás señales |
| `name` | Obligatorio. Nombre del evento, en snake_case |
| `trigger` | Qué lo activa, de la lista de abajo. Obligatorio, salvo que el evento use `steps` |
| `selector` | Obligatorio en los triggers de interacción y en `element-visible` |
| `selectorText`, `selectorHref` | Exigen que el elemento contenga ese texto o ese enlace. Con los dos, alcanza con uno |
| `eventType` | `'ecommerce'` para productos, carrito, pago y compra. `'custom'` para el resto |
| `filters` | En qué páginas y secciones vale |
| `parameters` | Datos que acompañan al evento |
| `duplicateConfig` | Evita repetir el evento durante un tiempo |
| `steps`, `when`, `remember`, `cleanup`, `delayMs`, `waitFor`, `frequency`, `emit` | Los bloques de lógica |

## Triggers

| `trigger` | Se activa cuando | Necesita |
| --- | --- | --- |
| `click` | Hacen clic en el elemento o dentro de él | `selector` |
| `form-submit` | Se envía el formulario | `selector` del formulario |
| `change` | Cambia un campo | `selector` |
| `pointerdown` | Presionan el elemento, antes del clic | `selector` |
| `element-visible` | Se ve el 10 % del elemento, aunque se agregue después. Si es mucho más alto que la pantalla, elige uno más pequeño dentro de él | `selector` |
| `page-view` | Se ve la página. Con `spa: true`, también en cada navegación sin recarga |  |
| `http-request` | Termina un pedido de red, de cualquier tipo | `xhrConfig` |
| `postmessage` | Llega un mensaje de otra ventana o de un iframe | `postMessageConfig` |
| `storage-change` | Cambia un dato guardado por el sitio. En la misma pestaña detecta lo que escribe, no lo que borra | `storageChangeConfig` |
| `focusin`, `focusout`, `input`, `mouseover`, `copy`, `paste` | El elemento recibe o pierde el foco, o escriben, pasan el puntero, copian o pegan en él | `selector` |
| `keydown` | Presionan una tecla en el elemento | `selector` y, para una tecla, `keyConfig` |
| `element-removed` | El elemento sale de la página | `selector` |
| `attribute-change` | Cambia un atributo del elemento | `selector` y `attributeChangeConfig` |
| `text-change` | Cambia el texto del elemento | `selector` |
| `visible-time` | El elemento estuvo a la vista un tiempo seguido | `selector` y `visibleConfig` |
| `scroll-depth` | Se recorrió una parte de la página. Una vez por ruta | `scrollConfig` |
| `page-leave` | La persona se va o esconde la pestaña. Una vez por ruta |  |
| `timer` | Pasó un tiempo en la página | `timerConfig` |

También valen `submit` (`form-submit`), `history-change` (`page-view`), `xhr` y `fetch` (`http-request`).

- `xhrConfig`: `{ endpoint, method, statusCodes, requestType }`. `endpoint` es una parte de la dirección, como `/api/pedido`; sin él vale cualquier pedido. `method` va en mayúsculas o `'ANY'`, `statusCodes` es una lista como `[200, 201]`, y `requestType` limita a `'fetch'` o `'xhr'`.
- `postMessageConfig`: `{ messageType, typeKey, origins }`. `messageType` se compara con `type` del mensaje, o con el camino que diga `typeKey`, como `payload.eventType`. `origins` limita de qué sitios se acepta, con la dirección completa: `https://juegos.ejemplo.com`.
- `keyConfig`: `{ key }`, con el nombre de la tecla, como `Enter`.
- `attributeChangeConfig`: `{ attribute, value }`. Sin `value`, vale cualquier cambio de ese atributo.
- `visibleConfig`: `{ ms }`. `scrollConfig`: `{ percent }`. `timerConfig`: `{ ms }`, desde que carga la página: para esperar después de un paso usa `delayMs`.
- `storageChangeConfig`: `{ storageType, key, path, direction }`, con `storageType` en `localStorage`, `sessionStorage` o `cookie`. Con `path`, el evento sale solo si cambió ese dato dentro del valor guardado, por ejemplo `balance` en un JSON. Con `direction`, solo si es un número que subió (`'increase'`) o bajó (`'decrease'`). `path` y `direction` no valen con `cookie`.

**Varios triggers para un evento.** Usa `triggers: [{ id, trigger, selector, ... }]` con `multiTriggerMode`: `'or'` (cualquiera), `'and'` (todos, en cualquier orden) o `'sequence'` (en ese orden). `sequenceConfig: { timeout }` fija el tiempo máximo entre pasos, en milisegundos; por defecto, 5 minutos. En los tres modos el evento se envía una sola vez por página, así que no sirve para contar clics repetidos. Deja también `trigger` con el del primero.

## Filtros

- `filters.pageFilter`: `{ enabled, paths, matchType, spa }`. `matchType` es `'exact'`, `'contains'` o `'regex'`, y hay que indicarlo: sin él vale cualquier página. `paths` son rutas (`/inicio`), sin dominio, y alcanza con que coincida una. Para medir en todo el sitio usa `enabled: false`.
- `filters.sectionFilter`: `{ enabled, selectors }`. El elemento tiene que estar dentro de una de esas secciones. No sirve para excluir: eso va en `selector`, por ejemplo `.comprar:not(footer .comprar)`.

## Parámetros

Cada uno lleva `key`, `source` y, según la fuente, `value`.

| `source` | Qué lee | `value` |
| --- | --- | --- |
| `fixed` | Un valor fijo | El valor. Con varios triggers, `triggerValues: { idDelTrigger: valor }` da uno distinto según cuál lo activó |
| `innerText` | El texto del elemento |  |
| `value` | El valor de un campo |  |
| `data-attribute` | Un atributo `data-*` | El nombre en camelCase, sin `data-`: `data-product-id` es `productId` |
| `href` | La dirección del enlace |  |
| `src` | La dirección de la imagen o el recurso |  |
| `index` | La posición entre sus hermanos, desde 0 |  |
| `parent`, `grandparent` | El texto del contenedor directo o del siguiente |  |
| `ancestor` | El texto de un contenedor más arriba, según `parentLevel` |  |
| `localStorage`, `sessionStorage`, `cookie` | Un dato guardado | La clave. Si es JSON, `capturedValue` es el camino, como `items[0].price`, y hay que indicarlo; si no lo es, se envía el texto entero |
| `pageUrl`, `pagePath`, `pageHostname` | La dirección, la ruta o el dominio |  |
| `urlParam` | Un parámetro de la dirección, como `?plan=pro` | El nombre del parámetro |
| `pathSegment` | Una parte de la ruta | La posición desde 0. Con un número negativo cuenta desde el final: `-1` es la última |
| `storageChangeDelta` | Cuánto subió o bajó el dato que activó un `storage-change`, sin signo |  |
| `storagePreviousValue` | El valor que tenía ese dato antes del cambio |  |
| `generatedId` | Un identificador nuevo en cada evento | Un prefijo opcional, como `rec_` |
| `attribute` | Cualquier atributo del elemento | El nombre, como `aria-label` |
| `selectedText` | El texto de la opción elegida en una lista |  |
| `checked` | Si una casilla está marcada: `true` o `false` |  |
| `labelValue` | El valor que acompaña a un rótulo, como el número junto a «Costo total» | El texto del rótulo |
| `count` | Cuántos elementos hay | El selector |
| `pageTitle`, `referrer`, `viewportWidth` | El título, la página anterior o el ancho de la ventana |  |
| `meta` | El contenido de una etiqueta `meta` | Su `name` o `property` |
| `windowVariable` | Un dato que la aplicación deja a la vista. Nunca llama a una función | El camino, como `app.user.plan` |
| `dataLayer` | Un dato de la capa de datos, del envío más reciente que lo traiga | El camino, como `cart.total` |
| `remembered` | Un dato recordado con `remember` | El nombre |
| `computed` | Una cuenta entre datos |  |
| `timestamp`, `flowElapsedMs` | El momento actual, o cuánto pasó desde el primer paso de un flujo, en milisegundos |  |
| `postMessageData` | Un dato del último mensaje recibido | El camino |
| `httpResponseData`, `httpRequestPayload` | Un dato de la respuesta o del pedido de red | El camino. `httpUrlFilter` elige el pedido por su dirección, y es obligatorio si el trigger no es de red |

- `fallbacks` da alternativas en orden si la fuente no trae nada, cada una con su `source` y sus campos: `fallbacks: [{ source: 'innerText', elementSelector: '.card' }]`.
- `storageChangeDelta` y `storagePreviousValue` leen el último `storage-change` que contó. Sin ninguno llegan vacíos.
- `generatedId` sirve solo si el sitio no da un identificador: no permite cruzar el evento con los datos del negocio, y recargar la página genera otro.
- `elementSelector` lee el dato de un contenedor del elemento en vez del propio, por ejemplo `.product-card` desde su botón. Busca solo hacia arriba.
- `childSelector` lee de un elemento dentro de ese contenedor, como `.name` dentro de la tarjeta. `targetSelector` lee de cualquier elemento de la página, como el campo del monto al hacer clic en «Pagar». Los tres valen con `innerText`, `value`, `data-attribute`, `href`, `src`, `attribute`, `selectedText` y `checked`.
- `transform` deja el dato en la forma que sirve, con pasos en orden: `[{ extract: '/planes/(\\w+)' }, { map: { pro: 'Profesional' }, otherwise: 'otro' }]`. Los pasos son `extract` (un patrón; toma el primer grupo, o el que diga `group`), `replace` (`{ pattern, with }`), `map` (una tabla, con `otherwise` para lo que no esté), `split` (`{ by, pick }`), `slice`, `trim`, `lower`, `upper`, `number`, `round` y `hash`.
- `hash` convierte en un código un identificador interno, como un número de cliente. No lo uses con documentos, teléfonos ni correos: se pueden deducir probando valores, así que siguen siendo datos personales.
- `default` es el valor que se envía cuando no hay dato.
- `computed` lleva `operation` (`add`, `subtract`, `multiply`, `divide`, `min`, `max` o `concat`) y `operands`, una lista de valores fijos, fuentes o datos recordados: `operands: [{ source: 'value', targetSelector: '#monto' }, { remembered: 'envio' }]`. `concat` une textos con `separator`.
- `dataLayer` admite `dataLayerEvent` para leer solo de los envíos con ese `event`.
- `paramType` ubica el dato en un evento `ecommerce`: `'event_data'` (por defecto), `'ecommerce'` (`currency`, `value`, `transaction_id`) o `'item'` (datos de cada producto).
- Con `'item'`, una acción dentro de un producto envía solo ese producto. Una lista o un carrito envía todos si cada uno tiene la clase `product`, `item`, `cart-item`, `product-card` o `product-item`, o el atributo `data-product`; si no, uno solo.
- Los elementos dentro de un componente web con shadow DOM no se pueden elegir: usa el selector del componente que los contiene.

**Cómo llegan los datos.** El SDK descarta los vacíos, los nulos y el número 0, convierte a número los textos numéricos («S/ 20.50» llega como 20.5) y pasa las claves a snake_case. Un «0» leído como texto sí se envía. El signo menos se pierde: «-20» es 20. Se cortan a dos decimales («0.0049» es 0) y un solo separador con tres cifras es de miles («1.005» es 1005). Las claves que contienen `id` no se convierten a número. Los demás textos van en minúsculas y sin tildes; solo conservan las mayúsculas `id`, `item_id`, `transaction_id`, `sku`, `ref`, `coupon`, `affiliation` y los códigos postales.

## Bloques de lógica

Se combinan libremente.

**Condiciones.** `when` es una lista: el evento sale solo si se cumplen todas.

```js
when: [
  { value: { source: 'value', targetSelector: '#monto' }, atLeast: 100 },
  { any: [{ value: { source: 'urlParam', value: 'plan' }, oneOf: ['pro', 'anual'] }, { not: { value: { remembered: 'visitas' }, lessThan: 3 } }] }
]
```

`value` y lo que se compara pueden ser un valor fijo, una fuente o un dato recordado (`{ remembered: 'nombre' }`). Las comparaciones son `exists`, `equals`, `notEquals`, `contains`, `notContains`, `matches` (un patrón), `oneOf`, `greaterThan`, `lessThan`, `atLeast`, `atMost` y `near` con `tolerance`. Los textos se comparan sin mayúsculas ni tildes, y «S/ 1,250.50» se lee como número. `any` pide una, `all` todas y `not` invierte.

**Memoria.** `remember: [{ as, source… }]` guarda un dato cuando el evento se cumple, y `remembered` lo lee después, también desde otro evento.

- `scope` dice cuánto vive: `page` (hasta recargar), `session` (la pestaña) o `user` (el navegador, por defecto). Dentro de un flujo vale `flow`, por defecto: el dato es de ese recorrido.
- `expiresMs` lo hace vencer.
- `increment` cuenta en vez de guardar: `{ as: 'intentos', increment: 1 }`.
- `emit: false` hace que el evento no se envíe: sirve para recordar o limpiar.

**Limpieza.** `cleanup: { forget, reset, removeStorage }` corre cuando el evento se cumple.

- `forget` borra datos recordados: una lista de nombres, o `'all'`.
- `reset` cierra los recorridos abiertos de flujos: `'self'`, `'all'` o una lista de `id`.
- `removeStorage` quita datos que guardó el sitio: `[{ storageType, key }]`.

También va en un paso y en `otherwise`.

**Espera.** `delayMs` espera un tiempo fijo antes de evaluar y leer. `waitFor: { source…, timeoutMs }` espera hasta que un dato exista, y si no aparece el evento no sale.

**Frecuencia.** `frequency: { max, per }` limita cuántas veces cuenta, con `per` en `page`, `session` o `user`.

**Pasos.** `steps` encadena señales de cualquier tipo, y el evento sale cuando se cumple el último.

```js
{
  id: 'pago_confirmado', name: 'purchase', eventType: 'ecommerce',
  steps: [
    { trigger: 'click', selector: '[data-action="pay"]',
      remember: [{ as: 'monto', source: 'value', targetSelector: '#monto' }] },
    { trigger: 'storage-change',
      storageChangeConfig: { storageType: 'localStorage', key: 'user', path: 'balance', direction: 'increase' },
      when: [{ value: { source: 'storageChangeDelta' }, near: { remembered: 'monto' }, tolerance: 3 }] }
  ],
  within: 3600000,
  otherwise: { name: 'pago_sin_confirmar' },
  parameters: [{ key: 'value', source: 'storageChangeDelta', paramType: 'ecommerce' }]
}
```

- Cada paso lleva su `trigger` y lo que ese trigger necesita, y admite `when`, `remember`, `cleanup`, `delayMs` y `waitFor`.
- El recorrido sigue aunque cambie la página, y puede haber varios abiertos a la vez.
- Un paso avanza el recorrido más reciente que lo esté esperando y cumpla sus condiciones.
- `within` es el plazo desde el primer paso, en milisegundos. Sin él vale una hora.
- `otherwise: { name, parameters, cleanup }` envía otro evento cuando un recorrido vence sin terminar. Sin `parameters` lleva lo que recordó. Sale cuando la persona vuelve al sitio, no en el instante exacto.
- `when`, `frequency`, `remember` y `cleanup` del evento valen para el final.

**Variantes.** Para el mismo evento con otra forma según el contexto, registra dos con el mismo `name`, cada uno con su `when`: por ejemplo, según `viewportWidth`.

## Repetidos

El SDK ya ignora un clic repetido en medio segundo y un evento idéntico en 2 segundos. Para más tiempo usa `duplicateConfig: { enabled: true, timeout, scope, persistence }`: `timeout` en milisegundos, `scope: 'page'` lo cuenta por página, y `persistence` en `localStorage` o `sessionStorage` lo recuerda entre páginas.

## Datos entre páginas

`storageConfigs: [{ storageType, key, parameterIds }]` guarda los parámetros con esas `key` para leerlos en otra página. `deleteStorageConfigs: [{ storageType, key, timing }]` los borra: `'init'` antes de leer los datos y `'after'` con la siguiente interacción. No guardes datos personales.

## Límites de la 2.4.0

Es la versión publicada. La consola dice cuál carga el sitio en `[tracking-sdk] activado`.

- **Textos que no son JSON.** `httpRequestPayload`, `httpResponseData`, `postMessageData` y `capturedValue` envían el texto completo si no leen el camino pedido, hasta una contraseña. Úsalos solo con JSON.
- **`user_id`.** Ponlo en el primer nivel: dentro de una clave que contiene «id», como `identity` o `video`, no se cifra.
- **Textos.** Un texto sin cifras con saltos de línea o espacios dobles se descarta; con cifras, sus palabras se pegan. Agrega `transform: [{ trim: true }]`.
- **Montos.** En cuentas, comparaciones y `number`, «S/. 20» o «Bs. 100», con punto después de la moneda, se leen mal. Quita antes la moneda con `replace`.
- **Fechas, horas y rangos.** «2026-12-30» o «10:30» llegan como un número sin sentido.
- **Respuestas de red.** Una respuesta vacía o de texto puede no medirse si el evento lee la respuesta. `httpResponseData` solo funciona en `parameters`, no en `fallbacks`, `when` ni `steps`, y un `httpUrlFilter` sin coincidencias lee el último pedido.
- **Varios triggers.** Si la señal no cumple un filtro o `when`, el evento ya no sale en esa página. Una secuencia vencida no vuelve a empezar hasta recargar. Dos triggers en el mismo elemento no se cumplen con un solo clic.
- **Almacenamiento.** Con un `storage-change`, el sitio recibe sus propios cambios como si vinieran de otra pestaña. No lo uses si escucha el evento `storage`.
- **`page-view`.** No espera el contenido si el dato sale de `attribute`, `selectedText`, `checked`, `count`, `labelValue` o de una alternativa.
- **`element-visible`.** Registrado en el `<head>`, no ve lo que la página ya trae.
- **Esperas.** Con `delayMs` o `waitFor`, un evento de red o de mensajes puede leer la respuesta de otro.
- **Flujos y secuencias.** Un flujo que termina en `page-view` puede salir sin los datos que la página dibuja. Una secuencia que empieza en `page-view` puede no salir si lo siguiente ya se vio mientras la página cargaba.
- **Cambios seguidos.** Dos `change` del mismo campo en menos de medio segundo cuentan como uno, con el primer valor.
- **Elementos dibujados de nuevo.** `text-change` no ve el cambio si el sitio reemplaza el elemento. `element-removed` cuenta uno solo si sale un contenedor con varios.
- **Datos guardados.** Un JSON sin `capturedValue` se envía entero. Indica siempre el camino.
- **Errores de red del sitio.** Con un evento de red, el sitio deja de recibir `unhandledrejection` de sus `fetch`.

**Pendiente de publicar.** La 2.4.1 corrige los límites de esta lista: la red y los mensajes que no son JSON dan vacío (un formulario se lee por el nombre del campo) y las fechas, horas y rangos llegan como texto. Hasta que se publique, no cuentes con eso.
