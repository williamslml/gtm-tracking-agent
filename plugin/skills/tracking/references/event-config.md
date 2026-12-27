# Configuración de un evento del SDK

Es el objeto que recibe `window.tracker.registerEvent(...)`, y el mismo que se manda en `browser_preview_event_config` y en `qaSpec.eventConfig`.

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
|---|---|
| `id` | Obligatorio y único en el sitio. Dos eventos con el mismo `id` se pisan |
| `name` | Obligatorio. Nombre del evento. El SDK lo convierte a snake_case, así que escríbelo ya en ese formato |
| `trigger` | Obligatorio. Qué lo activa, de la lista de abajo |
| `selector` | Obligatorio en los triggers de interacción y en `element-visible` |
| `selectorText`, `selectorHref` | Exigen además que el elemento contenga ese texto o ese enlace. Con los dos, alcanza con uno |
| `eventType` | `'ecommerce'` para productos, carrito, pago y compra. `'custom'` para el resto |
| `filters` | En qué páginas y secciones vale |
| `parameters` | Datos que acompañan al evento |
| `duplicateConfig` | Evita repetir el evento durante un tiempo |

## Triggers

| `trigger` | Se activa cuando | Necesita |
|---|---|---|
| `click` | Hacen clic en el elemento o dentro de él | `selector` |
| `form-submit` | Se envía el formulario | `selector` del formulario |
| `change` | Cambia un campo | `selector` |
| `pointerdown` | Presionan el elemento, antes del clic | `selector` |
| `element-visible` | El elemento aparece en pantalla, aunque se agregue después | `selector` |
| `page-view` | Se ve la página. Con `spa: true`, también en cada navegación sin recarga | |
| `http-request` | Termina un pedido de red, de cualquier tipo | `xhrConfig` |
| `postmessage` | Llega un mensaje de otra ventana o de un iframe | `postMessageConfig` |
| `storage-change` | Cambia un dato guardado por el sitio | `storageChangeConfig` |

`submit` equivale a `form-submit`, `history-change` a `page-view`, y `xhr` y `fetch` a `http-request`. Usa los nombres de la tabla.

- `xhrConfig`: `{ endpoint, method, statusCodes, requestType }`. `endpoint` es una parte de la dirección y conviene darlo siempre: sin él vale cualquier pedido. `method` va en mayúsculas o `'ANY'`, `statusCodes` es una lista como `[200, 201]`, y `requestType` limita a `'fetch'` o `'xhr'`.
- `postMessageConfig`: `{ messageType }`, que se compara con `data.type` del mensaje.
- `storageChangeConfig`: `{ storageType, key }`, con `storageType` en `localStorage`, `sessionStorage` o `cookie`.

**Varios triggers para un evento.** Usa `triggers: [{ id, trigger, selector, ... }]` con `multiTriggerMode`: `'or'` (cualquiera), `'and'` (todos, en cualquier orden) o `'sequence'` (en ese orden). `sequenceConfig: { timeout }` fija el tiempo máximo entre pasos, en milisegundos; por defecto, 5 minutos. En los tres modos el evento se envía una sola vez por página, así que no sirve para contar clics repetidos. Deja también `trigger` con el del primero, porque la prueba lo exige.

## Filtros

- `filters.pageFilter`: `{ enabled, paths, matchType, spa }`. `matchType` es `'exact'`, `'contains'` o `'regex'`, y hay que indicarlo: sin él vale cualquier página. `paths` son rutas (`/inicio`), sin dominio, y alcanza con que coincida una. Para medir en todo el sitio usa `enabled: false`.
- `filters.sectionFilter`: `{ enabled, selectors }`. El elemento tiene que estar dentro de una de esas secciones. No sirve para excluir: eso va en `selector`, por ejemplo `.comprar:not(footer .comprar)`.

## Parámetros

Cada uno lleva `key`, `source` y, según la fuente, `value`.

| `source` | Qué lee | `value` |
|---|---|---|
| `fixed` | Un valor fijo | El valor |
| `innerText` | El texto del elemento | |
| `value` | El valor de un campo | |
| `data-attribute` | Un atributo `data-*` | El nombre en camelCase, sin `data-`: `data-product-id` es `productId` |
| `href` | La dirección del enlace | |
| `src` | La dirección de la imagen o el recurso | |
| `index` | La posición entre sus hermanos, desde 0 | |
| `parent`, `grandparent` | El texto del contenedor directo o del siguiente | |
| `ancestor` | El texto de un contenedor más arriba, según `parentLevel` | |
| `localStorage`, `sessionStorage`, `cookie` | Un dato guardado | La clave. Si es JSON, `capturedValue` es el camino, como `items[0].price` |
| `pageUrl`, `pagePath`, `pageHostname` | La dirección, la ruta o el dominio | |
| `postMessageData` | Un dato del último mensaje recibido | El camino |
| `httpResponseData`, `httpRequestPayload` | Un dato de la respuesta o del pedido de red | El camino. `httpUrlFilter` elige el pedido por su dirección, y es obligatorio si el trigger no es de red |

- No existe una fuente que lea la capa de datos. Si el dato solo está ahí, usa el evento que ya envía el sitio.
- `elementSelector` lee el dato de un contenedor del elemento en vez del propio, por ejemplo `.product-card` desde su botón. Funciona con `innerText`, `value`, `data-attribute`, `href` y `src`, y busca solo hacia arriba.
- `paramType` ubica el dato en un evento `ecommerce`: `'event_data'` (por defecto), `'ecommerce'` (`currency`, `value`, `transaction_id`) o `'item'` (datos de cada producto).
- Con `'item'`, una acción dentro de un producto envía solo ese producto. Una lista o un carrito envía todos si cada uno tiene la clase `product`, `item`, `cart-item`, `product-card` o `product-item`, o el atributo `data-product`. Con otras clases envía uno solo: dilo y busca el dato en otra fuente.
- Los elementos dentro de un componente web con shadow DOM no se pueden elegir: usa el selector del componente que los contiene.

**Cómo llegan los datos.** El SDK descarta los vacíos, los nulos y los ceros, convierte los textos con número a número («S/ 20.50» llega como 20.5) y pasa las claves a snake_case. Un precio 0 no se envía. Las claves que contienen `id` no se convierten a número. Los demás textos van en minúsculas y sin tildes; solo conservan las mayúsculas `id`, `item_id`, `transaction_id`, `sku`, `ref`, `coupon`, `affiliation` y los códigos postales.

## Repetidos

El SDK ya ignora un clic repetido en medio segundo y un evento idéntico en 2 segundos. Para más tiempo usa `duplicateConfig: { enabled: true, timeout, scope, persistence }`: `timeout` en milisegundos, `scope: 'page'` lo cuenta por página, y `persistence` en `localStorage` o `sessionStorage` lo recuerda entre páginas.

## Datos entre páginas

`storageConfigs: [{ storageType, key, parameterIds }]` guarda parámetros del evento para leerlos en otra página. `deleteStorageConfigs: [{ storageType, key, timing }]` los borra: `'init'` antes de leer los datos y `'after'` con la siguiente interacción. No guardes datos personales.
