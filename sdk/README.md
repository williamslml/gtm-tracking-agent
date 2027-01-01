# SDK de tracking

Mide lo que pasa en un sitio y lo envía a la capa de datos, listo para Google Tag Manager. Cada evento se describe con una configuración, sin escribir código del DOM: qué lo activa, qué condiciones cumple y qué datos lleva.

Es un solo archivo, sin dependencias y con licencia MIT. Funciona solo: el plugin GTM Tracking Agent lo usa, pero no hace falta para nada de esta guía.

| Guía | Qué trae |
| --- | --- |
| Esta página | Instalar, crear el primer evento, probarlo, actualizar |
| [Configuración](CONFIGURATION.md) | Todos los campos, triggers, fuentes de datos y bloques de lógica |
| [Ejemplos](EXAMPLES.md) | Eventos completos para copiar: clic, formulario, compra, servidor, iframe, flujos |
| [Novedades](changelog.json) | Qué cambia en cada versión |

## Instalar

Copia este código completo. Ya trae la última versión publicada, con su dirección exacta y su huella: si el archivo cambiara, el navegador no lo ejecuta.

<!-- instalar:inicio -->

```html
<!-- SDK de tracking 2.4.0 -->
<script>
(function () {
  // Cola: guarda los eventos que se registran antes de que llegue el archivo.
  var queue = window.trackerQueue = window.trackerQueue || [];
  window.tracker = window.tracker || {
    registerEvent: function (config) { queue.push(['register', config]); },
    track: function (name, data) { queue.push(['track', name, data]); },
    ecommerce: function (name, data, ecommerce) { queue.push(['ecommerce', name, data, ecommerce]); }
  };

  // Si el sitio ya cargó el SDK por otro lado, no lo pide otra vez.
  if (window.__trackingSdkDispatcher) return;

  // Clics y envíos que ocurren mientras el archivo viaja: el SDK los mide al llegar.
  var count = 0;
  function note(e) {
    if (window.__trackingSdkDispatcher) {
      document.removeEventListener('click', note, true);
      document.removeEventListener('submit', note, true);
      return;
    }
    if (e.target && count++ < 20) queue.push(['early', e.type, e.target, location.pathname, Date.now()]);
  }
  document.addEventListener('click', note, true);
  document.addEventListener('submit', note, true);

  var script = document.createElement('script');
  script.src = 'https://cdn.jsdelivr.net/gh/williamslml/gtm-tracking-agent@4d6342bd891c654b5074ef49ea3d78dd6c0c0e38/sdk/releases/2.4.0/tracking-sdk.min.js';
  script.integrity = 'sha384-dFunCuUQUy/j5rsSM0l77HbZ/e3XyT0QJ7C3HbFu/vNq6alGnSAycscrkPPDwfi9';
  script.crossOrigin = 'anonymous';
  script.async = true;
  document.head.appendChild(script);
})();
</script>
```

<!-- instalar:fin -->

Ponlo en uno de estos dos lugares, nunca en los dos:

- **En GTM.** Un tag de HTML personalizado con el trigger **Initialization - All Pages**.
- **En el código del sitio.** En el `<head>`, antes del código de GTM. Es la forma de no perder los clics que ocurren antes de que cargue GTM.

No reemplaces la dirección por una rama ni por `latest`: la huella dejaría de coincidir y el sitio dejaría de medir. Si el sitio tiene una política de contenido, agrega `https://cdn.jsdelivr.net` a `script-src`.

Abre la consola del navegador. Tiene que aparecer una sola vez:

```text
[tracking-sdk] activado vX.Y.Z (readyState=…, body=si|no)
```

Si dice `carga duplicada ignorada`, el sitio ya lo cargaba por otro lado: deja uno.

El SDK ocupa `window.tracker`. Si el sitio ya usa ese nombre para otra herramienta, la reemplaza: compruébalo antes de instalar, escribiendo `window.tracker` en la consola.

## Crear el primer evento

```html
<script>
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
</script>
```

En GTM va en un tag de HTML personalizado con el trigger **Page View**. En Initialization podría ejecutarse antes que el tag del SDK, cuando `window.tracker` todavía no existe.

Cada evento necesita un `id` único en el sitio. Lo demás está en [Configuración](CONFIGURATION.md).

## Recibirlo en GTM

El SDK escribe en la capa de datos con una de estas dos formas:

```js
{ event: 'custom.track', event_name: 'cta_click', event_data: { section: 'hero' } }
{ event: 'ecommerce.track', event_name: 'add_to_cart', ecommerce: { … } }
```

Para enviarlo a GA4 o a otra plataforma:

1. Crea una variable de capa de datos para `event_name` y otra por cada dato, como `event_data.section`.
2. Crea un trigger de evento personalizado con `custom.track` y la condición **`event_name` es igual a `cta_click`**. Sin esa condición se activa con cualquier evento del SDK.
3. Crea el tag de la plataforma con ese trigger.

## Probar

- **¿Salió?** Mira `window.dataLayer` en la consola o la vista previa de GTM.
- **¿Por qué no salió?** `window.tracker.getTrace()` devuelve las últimas decisiones del SDK, con el `id` del evento y el motivo:

| `reason`       | Qué pasó                                                      |
| -------------- | ------------------------------------------------------------- |
| `emitted`      | Se envió                                                      |
| `done`         | Se cumplió, pero lleva `emit: false`                          |
| `when`         | No cumplió una condición                                      |
| `frequency`    | Ya contó las veces que permite `frequency`                    |
| `duplicate`    | Es una repetición                                             |
| `waitFor`      | El dato esperado no apareció a tiempo                         |
| `step`         | Avanzó un paso del flujo                                      |
| `step-skipped` | Ocurrió un paso posterior sin haber pasado por los anteriores |
| `expired`      | El flujo venció                                               |
| `invalid`      | La configuración tiene un error                               |

Si no hay ninguna nota de ese `id`, la señal no ocurrió: revisa el `selector` y el filtro de página.

- **Un plazo largo.** `window.tracker.advanceTime(3600000)` adelanta una hora el reloj del SDK en esa página, para ver un vencimiento sin esperarlo.
- **Más detalle.** Define `window.__trackerDebug = true` antes de cargar el SDK.

Prueba también el caso que no debe contar.

## Enviar un evento desde el código

Si el sitio ya sabe que algo ocurrió, no hace falta una configuración:

```js
window.tracker.track('cta_click', { section: 'hero' });
window.tracker.ecommerce('add_to_cart', {}, { currency: 'USD', value: 17, items: [{ item_id: 'A1' }] });
```

## Actualizar

Un sitio se queda con la versión que tiene hasta que alguien la cambia, así una versión nueva nunca lo afecta sin probarla antes. No hace falta actualizar siempre: mira si la novedad dice **Recomendada**, que corrige algo que puede hacer perder eventos, u **Opcional**, que solo agrega funciones.

**Cómo enterarte**

- **En la vista previa de GTM.** Desde la versión 2.4.0, la consola avisa si hay una más nueva. Un visitante nunca lo ve ni descarga nada por eso.
- **Por correo.** En el [repositorio](https://github.com/williamslml/gtm-tracking-agent), elige **Watch**, **Custom** y **Releases**: GitHub te escribe cuando se anuncia una versión.

**Cómo hacerlo**

1. Reemplaza el código de instalación completo por el de [Instalar](#instalar). La dirección y la huella cambian juntas.
2. En la vista previa, comprueba que la consola muestre la versión nueva y que tus eventos principales sigan saliendo.
3. Publica. Para volver atrás, publica la versión anterior del contenedor o repón el código que tenías.

Los eventos no se tocan: la configuración de una versión sigue valiendo en las siguientes con el mismo primer número.

## Qué hace con los datos

- Pasa las claves a `snake_case` y quita vacíos, nulos y el número 0.
- Pasa los textos a minúsculas, sin tildes y con un máximo de 500 caracteres. Los identificadores conservan sus mayúsculas.
- Convierte números escritos como texto: `"USD 17"` a `17`, `"1.234,56"` a `1234.56`. El signo menos se pierde. Los decimales se cortan a dos, sin redondear (`"0.0049"` llega como 0), y un único separador seguido de tres cifras se lee como de miles (`"1.005"` llega como 1005). Para conservar un valor exacto, envíalo como número.
- **`user_id`** (también `userId` y `userid`) se envía como SHA-256, después de quitar espacios y pasar a minúsculas. Es el único parámetro con ese trato: no envíes otros datos personales. Hasta la versión 2.4.0 ponlo en el primer nivel: dentro de una clave que contiene «id», como `identity`, no se cifra.
- Ignora un evento idéntico durante 2 segundos y descarta los que superan 50 KB.
- Antes de cada evento limpia `event_data` y `ecommerce`, para que GTM no lea valores del anterior.

## Comportamientos que conviene conocer

- **Arranque.** Empieza a escuchar al ejecutarse, sin esperar al DOM. Un clic anterior se mide si tiene menos de 30 segundos, con la ruta en la que ocurrió, aunque la página ya haya quitado el elemento.
- **`page-view`.** Se dispara en `DOMContentLoaded`, o en `load` si algún parámetro lee el contenido de la página.
- **SPA.** Con `pageFilter.spa: true` cuentan `pushState`, `replaceState` y `popstate`. Un sitio que usa `replaceState` para sus filtros generará una vista por cada cambio. Escribir de nuevo la misma dirección no cuenta.
- **Volver con «Atrás».** Si el navegador muestra la página guardada sin recargarla, cuenta como otra vista.
- **Páginas cargadas por adelantado.** Las vistas, los tiempos y los elementos a la vista esperan a que la persona abra la página. La 2.4.1, todavía sin publicar, hará lo mismo con la red, el almacenamiento y los mensajes.
- **`element-visible`.** Detecta también elementos que aparecen después. Si dos pasos o dos triggers en secuencia aparecen a la vez, con la 2.4.0 el evento puede no salir. La 2.4.1, todavía sin publicar, los cuenta en el orden configurado.
- **Almacenamiento bloqueado.** El evento se envía igual; los parámetros que salían de ahí quedan vacíos. Con la 2.4.1, todavía sin publicar, `frequency` y `steps` seguirán funcionando mientras no se recargue la página.

## Construcción y publicación

La fuente es [`tracking-sdk.js`](tracking-sdk.js). El proceso para publicar está en [docs/SDK_RELEASE.md](../docs/SDK_RELEASE.md).
