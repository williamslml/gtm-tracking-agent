# SDK de tracking

Motor declarativo de eventos para Google Tag Manager. Cada evento se describe con una configuración y el SDK detecta la interacción, lee los parámetros y envía el resultado a la capa de datos. Un solo archivo, sin dependencias, licencia MIT.

## Cargarlo

Usa siempre el commit completo y la huella SRI. Los dos están en [`sdk-release.json`](../server/src/config/sdk-release.json). Nunca una rama ni `latest`: el navegador rechazaría un archivo distinto y el sitio dejaría de medir.

```html
<script async crossorigin="anonymous"
  src="https://cdn.jsdelivr.net/gh/williamslml/gtm-tracking-agent@COMMIT/sdk/releases/VERSION/tracking-sdk.min.js"
  integrity="sha384-HUELLA"></script>
```

Es opcional que lo instale el plugin GTM Tracking Agent. Si se lo pides, crea esta etiqueta con los valores correctos, en el activador Initialization. También puedes ponerlo en el código del sitio, antes de GTM: el plugin lo detecta y no instala otro. Si el sitio tiene una política de contenido, `script-src` debe permitir `https://cdn.jsdelivr.net`.

### Cola de arranque

El archivo carga de forma asíncrona. Para llamar a `window.tracker` antes de que llegue, define la cola primero:

```html
<script>
window.trackerQueue = window.trackerQueue || [];
window.tracker = window.tracker || {
  registerEvent: function (cfg) { window.trackerQueue.push(['register', cfg]); },
  track: function (name, data) { window.trackerQueue.push(['track', name, data]); },
  ecommerce: function (name, data, eco) { window.trackerQueue.push(['ecommerce', name, data, eco]); }
};
</script>
```

El SDK procesa la cola al arrancar. La etiqueta que crea el plugin ya incluye la cola, avisa en la consola si el SDK no llegó en 5 segundos y anota los clics y envíos de formulario que ocurren mientras el archivo viaja: el SDK los mide al llegar, con la ruta en la que ocurrieron, si tienen menos de 30 segundos. También los mide si la página ya cambió de pantalla y quitó el elemento, siempre que el selector se pueda comprobar dentro de lo que se quitó. Lo que pasa antes de que cargue GTM no se puede recuperar.

Para lo mismo con una instalación manual, agrega después de la cola:

```html
<script>
(function () {
  var count = 0;
  function note(e) {
    if (window.__trackingSdkDispatcher) return;
    if (e.target && count++ < 20) window.trackerQueue.push(['early', e.type, e.target, location.pathname, Date.now()]);
  }
  document.addEventListener('click', note, true);
  document.addEventListener('submit', note, true);
})();
</script>
```

### Comprobar la carga

La consola muestra una de estas líneas:

- `[tracking-sdk] activado vX.Y.Z (readyState=…, body=si|no)`
- `[tracking-sdk] carga duplicada ignorada (ya activo: vX.Y.Z)`: gana la primera carga y la segunda no hace nada.

Con `window.__trackerDebug = true` se muestra el detalle de cada decisión.

## Cómo se usa

### Registrar un evento

```html
<script>
(function () {
  window.tracker.registerEvent({
    id: 'cta_principal',
    name: 'cta_click',
    trigger: 'click',
    selector: '.hero a.cta',
    parameters: [
      { key: 'link_text', source: 'innerText' },
      { key: 'link_url', source: 'href' },
      { key: 'section', source: 'fixed', value: 'hero' }
    ]
  });
})();
</script>
```

En GTM va en una etiqueta HTML personalizada con el activador Page View. En Initialization podría ejecutarse antes que la etiqueta del SDK, cuando `window.tracker` todavía no existe.

| Campo | Uso |
|---|---|
| `id` | Identificador único del evento. |
| `name` | Nombre. Se envía en `snake_case` como `event_name`. |
| `trigger` | Qué lo dispara (abajo). |
| `selector` | Selector CSS. Obligatorio para interacciones y `element-visible`. |
| `selectorText`, `selectorHref` | Limitan por texto o enlace. |
| `eventType` | `'ecommerce'` para eventos de ecommerce. |
| `parameters` | Lista de `{ key, source, value? }`. |
| `filters` | `pageFilter` (`enabled`, `paths`, `matchType`: `contains`, `exact` o `regex`, y `spa`) y `sectionFilter` (`enabled`, `selectors`). |
| `duplicateConfig` | Evita repetir: `enabled`, `timeout` en ms, `scope: 'page'` y `persistence` (`localStorage` o `sessionStorage`). |
| `storageConfigs`, `deleteStorageConfigs` | Guardan o borran valores en el almacenamiento del navegador. |

**Activadores**

| Grupo | Valores |
|---|---|
| Interacción | `click`, `change`, `submit`, `form-submit`, `pointerdown` |
| Página | `page-view`, `history-change`, `element-visible` |
| Red | `http-request`, `xhr`, `fetch`, con `xhrConfig` (`endpoint`, `method`, `statusCodes`, `requestType`) |
| Otros | `postmessage` con `postMessageConfig`, `storage-change` con `storageChangeConfig` |

Para combinar varios, usa `triggers` y `multiTriggerMode`: `or`, `and` o `sequence`.

**Fuentes de parámetros**

`fixed`, `innerText`, `value`, `data-attribute`, `href`, `src`, `index`, `parent`, `grandparent`, `ancestor`, `localStorage`, `sessionStorage`, `cookie`, `urlParam`, `pathSegment`, `storageChangeDelta`, `storagePreviousValue`, `generatedId`, `postMessageData`, `httpResponseData`, `httpRequestPayload`, `pageUrl`, `pagePath` y `pageHostname`.

En ecommerce, `paramType` indica dónde va cada uno: `event_data` (por defecto), `ecommerce` o `item`.

### Lógica

Un evento puede combinar bloques generales: `steps` (varias señales en orden), `when` (condiciones), `remember` y la fuente `remembered` (memoria), `computed` (cuentas), `delayMs` y `waitFor` (esperas), `within` y `otherwise` (plazo y vencimiento), `frequency` (cuántas veces cuenta), `cleanup` (borrar memoria, reiniciar flujos o quitar datos guardados) y `emit: false` (no enviar). El detalle de cada uno está en la referencia de configuración del plugin, `plugin/skills/tracking/references/event-config.md`.

`window.tracker.getTrace()` devuelve las últimas decisiones del SDK, para saber por qué un evento no salió.

### Enviar un evento desde el código

```js
window.tracker.track('cta_click', { section: 'hero' });
window.tracker.ecommerce('add_to_cart', {}, { currency: 'USD', value: 17, items: [{ item_id: 'A1' }] });
```

### Qué llega a la capa de datos

```js
{ event: 'custom.track', event_name: 'cta_click', event_data: { section: 'hero' } }
{ event: 'ecommerce.track', event_name: 'add_to_cart', ecommerce: { … } }
```

El valor de `event` es siempre uno de esos dos. Un activador de GTM debe comparar también `event_name`; si no, se dispara con cualquier evento.

## Qué hace con los datos

- Pasa las claves a `snake_case` y quita vacíos, nulos y ceros.
- Pasa los textos a minúsculas, sin tildes y con un máximo de 500 caracteres. Los identificadores conservan sus mayúsculas.
- Convierte números escritos como texto: `"USD 17"` a `17`, `"1.234,56"` a `1234.56`.
- **`user_id`** (también `userId` y `userid`) se envía como SHA-256, después de quitar espacios y pasar a minúsculas. Es el único parámetro con ese trato: no envíes otros datos personales.
- Ignora un evento idéntico durante 2 segundos y descarta los que superan 50 KB.
- Antes de cada evento limpia `event_data` y `ecommerce`, para que GTM no lea valores del anterior.

## Comportamientos que conviene conocer

- **Arranque.** Empieza a escuchar al ejecutarse, sin esperar al DOM.
- **`page-view`.** Se dispara en `DOMContentLoaded`, o en `load` si algún parámetro lee el contenido de la página.
- **SPA.** Con `pageFilter.spa: true` cuentan `pushState`, `replaceState` y `popstate`. Un sitio que usa `replaceState` para sus filtros generará una vista por cada cambio. Escribir de nuevo la misma dirección no cuenta.
- **Volver con «Atrás».** Si el navegador muestra la página guardada sin recargarla, cuenta como otra vista.
- **Páginas cargadas por adelantado.** Nada se mide hasta que la persona abre la página.
- **`element-visible`.** Detecta también elementos que aparecen después.
- **Almacenamiento bloqueado.** El evento se envía igual; los parámetros que salían de ahí quedan vacíos.

## Construcción y publicación

La fuente es `sdk/tracking-sdk.js`, en el [repositorio](https://github.com/williamslml/gtm-tracking-agent). El proceso para publicar está en [docs/SDK_RELEASE.md](https://github.com/williamslml/gtm-tracking-agent/blob/main/docs/SDK_RELEASE.md).
