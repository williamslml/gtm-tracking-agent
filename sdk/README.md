# SDK de tracking (`window.tracker`)

Motor de eventos compartido que GTM Tracking Agent instala una sola vez por sitio (por GTM, solo en los containers con rol de constructor confirmado; nunca en uno que solo hace tracking, ver `docs/ARCHITECTURE.md` 12.5), **sin depender de cómo se instala**: funciona igual cargado por un tag de GTM (trigger built-in **Initialization - All Pages**), desde el `<head>` del sitio, inyectado por cualquier otro medio, o cargado dos veces sin querer (ver "Arranque e instalación"). Cada evento individual se registra después con una única llamada declarativa. El script que vive en cada tag de GTM nunca escribe lógica de DOM, red o storage a mano, solo una configuración de datos.

## Qué es este archivo

Las **fuentes de verdad** son dos, y `build.cjs` (ver abajo) las minifica y empaqueta juntas; nunca hay un contenido regenerado o editado a mano aparte. Si hay que cambiar el comportamiento del motor, se edita aquí, se sube la versión (`__trackingSdkVersion` y `QA_VERSION`) y se publica un release firmado. Nunca se edita el contenido ya publicado.

- **`tracking-sdk.js`**: el core, todo lo que corre en la visita de un visitante normal.
- **`tracker-qa.js`**: los overlays de QA manual (`?tracker_qa=`) y de selección visual asistida (`?tracker_pick=`). Son **herramienta interna nuestra**, así que el core los pide **bajo demanda**: si la URL no trae ninguno de esos dos parámetros, el navegador no descarga ni parsea ese archivo (son ~30% del código). La URL del módulo se deriva de la del propio core (`document.currentScript`), así que sale del mismo Worker de espacio que sirvió el core; no hay dirección de respaldo (sin URL propia, el módulo no se carga). Contrato entre ambos: el módulo solo usa la superficie pública (`window.tracker.*`) y el DOM, sin compartir estado interno.

### Seguridad de los links de QA y de selección visual

Los dos overlays corren en el sitio real de un cliente y hacen cosas que un tercero no debería poder disparar (`?tracker_qa=` registra un `EventConfig`; `?tracker_pick=` captura estructura del DOM y manda un POST). Por eso:

- **Los dos links van firmados** y el módulo verifica la firma **fuera del SDK** antes de registrar nada o de montar el panel. En escritorio el backend local firma con la clave Ed25519 del equipo (sobre `{ p, s, k }`) y verifica el Worker del espacio (`POST <origen>/qa/verify`) con la clave pública registrada. En la web firma con HMAC-SHA256 (`QA_LINK_SECRET`, ver `docs/ENVIRONMENT.md`) y verifica el backend (`POST /api/qa-links/verify`). Un payload sin firma, manipulado o vencido (10 minutos) se ignora con un aviso por consola. La verificación no puede hacerse dentro del SDK: este archivo es público, así que cualquier clave embebida aquí sería legible y la firma se podría falsificar. La clave privada o el secreto nunca salen del backend (`docs/SECURITY.md` §30).
- **Selección visual**: el POST final va **siempre** al Worker del que se cargó el módulo (`<origen>/qa/picks/:id`, con el sobre firmado tal como llegó) o, en la web, al origen inyectado en el build (`${origen}/api/element-picks/:id`, `GTM_AGENT_SDK_API_ORIGIN` en `sdk/build.cjs`). Nunca al `submitUrl` que venga dentro del link, porque ese campo permitiría exfiltrar datos. El Worker guarda solo el primer envío; el backend lo consume de forma atómica.
- **Sin un origen propio, el módulo falla cerrado**: ignora los links en vez de confiar en un origen que venga del propio link (ver "Origen de los overlays").

Dos piezas dentro del core:

1. **Despacho**: limpieza y normalización recursiva de cada valor antes de mandarlo al dataLayer (convierte todas las keys a snake_case, descarta vacíos, nulls, ceros y objetos vacíos, corta referencias circulares y profundidad excesiva, y **convierte números en texto a `number` sin asumir locale y quitándoles la moneda**: `"USD 17"` → `17`, `"S/.20.50"` → `20.5`, `"1.234,56"` → `1234.56`, `"1,234.56"` → `1234.56`), deduplicación de 2 segundos por evento, límite de 50KB por payload, y el patrón de reset (pushea `{event_data: null}`/`{event_data: null, ecommerce: null}` antes del push real, para que ninguna variable de GTM que lea un path anidado arrastre un valor del evento anterior). Se expone primero como `window.tracker`, con dos métodos: `track(name, eventData)` → `dataLayer.push({event: 'custom.track', event_name, event_data})`; `ecommerce(name, eventData, ecommerceData)` → `dataLayer.push({event: 'ecommerce.track', event_name, event_data, ecommerce})`. `event_name` sale de convertir `name` a snake_case. **`user_id` es el único parámetro con tratamiento propio** (también sus variantes `userId` y `userid`): se hashea automáticamente a SHA-256 (hex) en el momento del despacho, en cualquier profundidad del payload y exclusivamente para ese key. Un valor de texto o numérico se hashea (el número se convierte a texto antes); cualquier otro tipo (objeto, lista, booleano) se descarta, y un valor vacío también. El identificador nunca viaja crudo al dataLayer. **Antes de hashear se normaliza a lowercase y trim**, que es exactamente como lo calculan Google Ads (Enhanced Conversions) y Meta CAPI. Sin esa normalización el hash es válido pero no coincide con el de la plataforma para el mismo email, y el match rate cae en silencio.
2. **Engine**: delegación de eventos DOM, intercepción de red, multi-trigger (OR/AND/Sequence), MutationObserver, extracción de parámetros (18 fuentes), filtros, deduplicación de clicks y storage. Es enteramente autocontenido: normalización de texto, extracción de cookies, paths JSON y demás son métodos privados del propio motor (`_normalize`, `_getHref`, `_extractPathFromValue`...), nunca una librería de utilidades compartida aparte. Guarda una referencia interna a la pieza de despacho (capturada antes de pisar el global) y termina resolviendo `window.tracker` a sí mismo, así que el único método que necesita conocer el script de cada tag es `window.tracker.registerEvent(config)`.

La deduplicación de clicks (`_isRecentDuplicate`) incluye el `id` del evento en su clave: dos configs distintas registradas sobre el mismo elemento disparan las dos desde un mismo click, cada una con su propia ventana de dedup de 500ms.

## Arranque e instalación

El engine arranca **apenas se ejecuta el script**, no en `DOMContentLoaded`: `registerEvent`, la delegación de clicks y la intercepción de red quedan en pie desde el primer momento, así que una instalación desde `<head>` (o un script `async` que llega tarde) no pierde interacciones. Lo único que espera a que exista `document.body` es lo que no puede vivir sin él: el `MutationObserver` y los dos overlays de QA (`?tracker_qa=` / `?tracker_pick=`).

Cargarlo dos veces (por ejemplo, GTM y `<head>`) es un no-op: gana la primera carga y la duplicada se descarta, para no duplicar eventos en el dataLayer ni apilar wrappers de red. La protección aplica entre cargas que traigan el guard (v1.2.0 en adelante): una versión anterior cacheada en el navegador no tiene bandera que consultar, y por eso importa el `Cache-Control` correcto (ver "Cómo se sirve").

Por consola deja **exactamente dos líneas posibles**, nunca más (el módulo `tracker-qa.js`, que solo se carga cuando la URL trae `?tracker_qa=`/`?tracker_pick=`, agrega una tercera línea propia con su versión, y avisa si quedó desalineada con la del core):

- al quedar en pie: `[tracking-sdk] activado vX.Y.Z (readyState=loading, body=no)`. `readyState` y `body` dicen de dónde se instaló (`loading`/`no` = desde el `<head>`) y si el observer y los overlays quedaron diferidos;
- si esa carga fue un no-op (duplicada): `[tracking-sdk] carga duplicada ignorada (ya activo: vX.Y.Z)`.

Esa línea `activado` es también la forma de **verificar qué versión quedó activa** en un sitio real: abre la consola y compárala con la publicada (la declara el `sdk-manifest.json` del Worker del espacio). Con la propagación hay que tener cuidado: el `max-age=3600` hace que un navegador que ya tenía el archivo anterior lo siga usando hasta 1 hora. Para confirmar sin caché, recarga con *hard reload* o agrega un query param (`?v=<timestamp>`) a la URL del `<script>`.

Ninguna de las dos depende de `__trackerDebug`; ese flag gobierna los logs de detalle (decisiones de selector, errores de parámetro, etc.). No hay que confundir señales: `tracker.ready` en el dataLayer lo pushea el **despacho** al evaluarse, así que significa "`track()` está disponible", no "el engine está listo". La señal de engine listo es la línea `activado` de arriba.

## Snippet de cola (instalación por `<head>` con llamadas desde el HTML del sitio)

Si alguien va a llamar a `window.tracker.*` desde el HTML propio del sitio (por ejemplo, un `onclick` inline), esas llamadas pueden ocurrir **antes** de que el SDK termine de cargar (con GTM de por medio, o con un `<script async>`) y fallarían con `Uncaught TypeError: window.tracker is undefined`. Para ese caso va este snippet **antes que cualquier otra cosa** en el `<head>`, antes del `<script src>` del SDK:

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

Crea un `window.tracker` provisorio cuyos tres métodos solo **encolan** la llamada. Cuando el SDK real arranca (`processTrackerQueue`, dentro de `setup()`), replica cada item de la cola sobre el engine ya en pie y la vacía. Es el mismo código que el backend pone dentro del tag del SDK (`buildTrackingSdkTagHtml`, `apps/backend/src/gtm/tracking-sdk-install.ts`), unificado en un solo `<script>` junto con la carga del SDK real y un aviso por consola a los 5 segundos si el SDK no llegó y la cola quedó con items. Para una instalación a mano en el `<head>` sirve tal cual, **antes que cualquier otra cosa** y antes del `<script src>` del SDK.

- **Con la instalación por GTM ya viene incluido.** El tag del SDK que genera el backend trae este mismo buzón dentro de su `<script>` y corre en el trigger de Init, así que los tags de evento (que corren después, en Page View) encuentran `window.tracker.registerEvent` en pie y encolan la llamada si el SDK real todavía no llegó. El snippet de aquí es para llamadas escritas a mano en el sitio que no pasan por ese tag.
- **Una referencia guardada (`var t = window.tracker`) también funciona**: tanto el objeto de despacho del SDK como el provisorio del snippet delegan en el engine una vez que arrancó, así que `t.registerEvent(...)` sigue registrando (y `t.track`/`t.ecommerce` también). Aun así, se recomienda el lookup en vivo, porque es lo único que garantiza apuntar siempre a la superficie completa sin depender de qué objeto se capturó y cuándo.
- **Alcance de lo que recupera**: las llamadas encoladas, no lo que ya pasó. Un click ocurrido antes de que el SDK cargara no se detecta (nadie lo estaba observando), y un `registerEvent` encolado con trigger de red no tiene el historial de requests previos al arranque (mismo límite que tiene el interceptor).
- Si el sitio ya traía su propio `window.tracker` ajeno, el SDK lo pisa igual que sin snippet: el provisorio está pensado para sitios que no definen uno propio.

## Endurecimiento

Comportamientos que conviene conocer al armar un `EventConfig`:

- **SPA con `replaceState`**: cuando un evento pide `filters.pageFilter.spa: true`, el motor cuenta como navegación `history.pushState`, `history.replaceState` y `popstate`, los tres, igual que el trigger "History Change" de GTM. Cuidado con el falso positivo: un sitio que use `replaceState` para sincronizar query params sin cambiar de vista va a contar cada uno de esos cambios como page-view.
- **Storage no disponible**: con la cuota llena o el navegador bloqueando el storage (Brave, Safari en incógnito), el evento **igual llega al dataLayer**. Lo único que se degrada es lo que dependía de persistir: la dedup de `duplicateConfig` pasa a memoria (durante esa página) y los parámetros con fuente `localStorage`/`sessionStorage`/`cookie` quedan vacíos. El wrapper que el motor instala sobre el `setItem` del sitio (para detectar cambios dentro de la misma pestaña) no cambia el comportamiento del sitio: si su escritura falla, sigue viendo su propio error.
- **`element-visible` dinámico**: el selector no se resuelve una sola vez al registrar. Si el elemento aparece después (contenido cargado por JS, scroll infinito, modales), se observa igual apenas se agrega al DOM. En un navegador sin `IntersectionObserver`, los eventos `element-visible` se omiten (con `__trackerDebug` se avisa en la consola) y el resto del motor sigue funcionando.
- **Navegador sin `fetch`**: el motor no define un `fetch` propio. Solo intercepta `window.fetch` si el navegador ya lo trae, así que en ese caso los triggers de red de tipo `fetch` no disparan, pero el sitio no ve ningún `fetch` falso.
- **`page-view`: cuándo dispara la vista inicial.** Si ningún parámetro del evento depende del DOM renderizado (`innerText`, `value`, `data-attribute`, `href`, `src`, `parent`, `grandparent`, `ancestor`), dispara en **`DOMContentLoaded`**: no espera imágenes ni subrecursos, y no pierde al visitante que rebota en ese hueco. Si algún parámetro sí depende del DOM, espera **`load`**, con el fallback de `visibilitychange` → `hidden` para el rebote. Los eventos con `spa: true` disparan en el momento del registro (la vista inicial es una vista más) y después en cada `pushState`/`replaceState`/`popstate`.

## Cómo se usa (contrato `EventConfig`)

Cada tag de GTM generado para un evento hace exactamente esto (el `html` del tag incluye el `<script>` que lo envuelve, porque GTM inyecta el `html` como markup y el JavaScript sin envolver quedaría como texto inerte):

```html
<script>
(function() {
  'use strict';
  window.tracker.registerEvent({ /* EventConfig */ });
})();
</script>
```

El SDK no espera a `DOMContentLoaded` **para registrar** (arranca al ejecutarse el script, ver "Arranque e instalación"): el tag del SDK instala el buzón de arranque, así que `window.tracker.registerEvent` existe desde el trigger de Init y cualquier llamada queda encolada aunque el `<script src>` asíncrono todavía no haya terminado de cargar. Por eso los tags de evento no llevan ninguna guardia: van con su `EventConfig` tal cual y, por defecto, disparados en **Page View** (`[Agent] Page View - All Pages`). **Dom Ready también sirve** y se respeta igual que Window Loaded y los triggers de interacción (Click, Form Submit, Custom Event). El único trigger que el backend reemplaza es **Init**, que corre en el mismo instante del `gtm.js` y puede disparar antes que el propio tag del SDK (ahí `window.tracker` todavía es `undefined` y el tag fallaría con `Cannot read properties of undefined (reading 'registerEvent')`); ver `docs/ARCHITECTURE.md` 7.7. No hace falta guardia por una razón estructural: el orden de los triggers de GTM garantiza que los tags de Init corran antes que los de Page View, así que el buzón ya está en pie cuando corre el tag de evento, y el SDK real vacía la cola al arrancar. El `<script src>` es asíncrono y su orden contra los triggers **no es determinista** (el orden habitual es `gtm.js` → `gtm.dom` → `tracker.ready` → `gtm.load`, pero `tracker.ready` puede caer después de `gtm.dom` o de `gtm.load`), y justamente por eso la garantía es el buzón, no una espera. Del lado de la página no hay que hacer nada: el `EventConfig` se registra apenas el motor existe.

El schema completo de `EventConfig`/`ParameterSource`/`TriggerType` no se duplica en ningún documento: la fuente de verdad es el motor, `sdk/tracking-sdk.js` (ver también `docs/API.md`, «Contrato `window.tracker.registerEvent`»).

`name` es la identidad del evento en el dataLayer: `dispatch()` siempre empuja un tipo genérico (`custom.track`/`ecommerce.track`) más `event_name = toSnakeCase(name)`. Cualquier validación que quiera confirmar que *ese* evento llegó (la del propio panel, `startValidatePicker` con `purpose: 'validate'`, y la de Preview 1/QA del backend, `buildDataLayerMatcher` en `apps/backend/src/browser/datalayer.ts`) compara el par `entry.event === tipo` **y** `entry.event_name === toSnakeCase(name)`, nunca solo `entry.event`, porque comparar solo el tipo da un falso positivo con cualquier otro evento del sitio que dispare mientras se espera (ver `docs/ARCHITECTURE.md` 7.4). La otra mitad del registro: `registerEvent` guarda el config en `this._events[config.id]` (el `id`, **no** el snake_case del `name`), y el QA del backend usa esa clave para esperar a que el tag haya quedado registrado antes de interactuar (`waitForTrackerRegistration`, `apps/backend/src/browser/qa-interactions.ts`).

## Cómo se sirve: cada espacio, desde su propio Worker

No hay un SDK central ni un Worker común de GTM Tracking Agent que lo publique. Cada espacio (Worker y D1 en la cuenta de Cloudflare de quien lo organiza) sirve estos archivos como estáticos, así que el tráfico de los visitantes es del cliente:

- `https://<worker>.<cuenta>.workers.dev/sdk/v1/tracking-sdk.js` (core, el que cargan el tag de GTM y el snippet del `<head>`)
- `.../sdk/v1/tracker-qa.js` (overlays, bajo demanda)
- `.../sdk/v1/sdk-manifest.json` (versión, SHA-256 y tamaño de cada archivo, versión mínima de la app y notas)

`apps/cloudflare/wrangler.toml` declara `[assets] directory = "./public"` con `run_worker_first = false` (pedir un archivo no invoca el Worker) y `public/_headers` fija `Content-Type: application/javascript`, CORS abierto (el archivo se carga desde el sitio del cliente y el módulo de QA se inyecta dinámicamente), `X-Content-Type-Options: nosniff` y `Cache-Control: public, max-age=3600, must-revalidate` (300 s para el módulo de QA, `no-cache` para el manifiesto; nunca `immutable`, porque la ruta es estable). Cada archivo empieza con `/*! gtm-agent-tracking-sdk <versión> <archivo> */`. Durante una versión, la app también acepta el encabezado `relay-tracking-sdk` del nombre anterior del producto (se quita con el Worker 8, ver `ROADMAP.md`).

**Consecuencia para los sitios:** si el sitio de un cliente tiene una política de contenido (CSP), `script-src` debe permitir el origen del Worker de su espacio. La pantalla de instalación del SDK de cada propiedad muestra ese origen.

## Construcción

`npm run sdk:build` (`sdk/build.cjs`) escribe en `sdk/dist/` (ignorado por git) los dos archivos minificados con esbuild y `sdk-manifest.json`. Es determinista: la misma fuente y la misma versión de esbuild dan los mismos bytes, sin fechas ni rutas del equipo. La versión sale de las fuentes y `sdk/release.json` aporta `minAppVersion` y las notas del release (se editan al subir la versión). `node sdk/build.cjs --out <carpeta>` elige otra salida (`npm run dev:cloudflare` lo usa para `apps/cloudflare/public/sdk/v1/`).

**Origen de los overlays.** Sin `GTM_AGENT_SDK_API_ORIGIN` (el build normal, el que sirve cada espacio), `tracker-qa.js` toma el origen de su propia URL (`document.currentScript`, o `__trackingSdkQaModuleUrl`, que deja el core al inyectarlo): es el Worker del espacio, que verifica (`/qa/verify`) y recibe la selección (`/qa/picks/:id`). Solo acepta `https` (o `http` en `localhost`). El backend de escritorio corre en `127.0.0.1` y nunca lo llama un sitio público. Con `GTM_AGENT_SDK_API_ORIGIN=https://…` (web) usa las rutas `/api/...` de ese origen. El QA y el preview que hace la propia app (Playwright) no usan los overlays.

## Quién lo publica en cada espacio

- **Al crear un espacio**: `apps/desktop/src/space-provisioner.cjs` construye el SDK que trae la app, lo copia a `public/sdk/v1/` del proyecto, publica el Worker, comprueba que sirve el mismo manifiesto y anota la versión en D1 (`gtm_agent_sdk_install`).
- **Al actualizar un espacio** («Actualizar»): publica el SDK de la app, o vuelve a publicar el release firmado que el espacio ya tenía si es más nuevo (nunca baja de versión).
- **«Actualizar SDK»** (opcional, solo quien organiza): descarga el último release firmado, verifica firma y hashes y lo despliega con respaldo y vuelta atrás. Ver `docs/SECURITY.md` §29.

## Releases firmados

`.github/workflows/release-sdk.yml` se dispara con un tag `sdk-vX.Y.Z` (o a mano con el tag): construye con `sdk/build.cjs`, firma `sdk-manifest.json` con Ed25519 (`scripts/sdk-sign.cjs`, secreto `SDK_SIGNING_KEY`) y sube `tracking-sdk.js`, `tracker-qa.js`, `sdk-manifest.json` y `sdk-manifest.sig.json` como assets de un GitHub Release inmutable del repositorio público `williamslml/gtm-tracking-agent`. El tag tiene que ser `sdk-v<versión del SDK>`.

Una sola vez, en un equipo propio: `npm run sdk:keygen` genera el par de llaves. La pública se agrega a `apps/desktop/src/sdk-release-key.json` (con su id, hoy `gtm-agent-sdk-2026-12`) y se publica una versión de la app; la privada va solo al secreto `SDK_SIGNING_KEY` del repositorio y nunca se versiona. Para rotar, se agrega la llave nueva a esa lista antes de firmar con ella. Como el repositorio es público, la app encuentra los releases sin token. `GTM_AGENT_SDK_RELEASES_URL` permite usar otro espejo con la misma forma de la API de GitHub Releases.

El release vigente es `sdk-v1.3.0`, firmado con la llave `gtm-agent-sdk-2026-12`.

## Versionado

La ruta pública `/sdk/v1/` es estable y su contrato no cambia dentro de la versión mayor 1. Un cambio incompatible que no pueda convivir con instalaciones existentes usaría otra ruta (`/sdk/v2/`) y una propiedad nueva de origen, nunca una reescritura del contrato de `/sdk/v1/`. Mientras la ruta sea estable, un navegador usa su copia hasta 1 hora (`max-age`) antes de revalidar con `ETag`.
