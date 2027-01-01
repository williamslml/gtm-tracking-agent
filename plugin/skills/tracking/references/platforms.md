# Plataformas

Base, datos y nombres de cada una están en [generated/platforms.md](generated/platforms.md), y los eventos que reconocen en [generated/native-events.md](generated/native-events.md). No escribas estos valores de memoria.

## Conectar

1. Revisa lo que hay con `gtm_list_platform_connections` y `gtm_get_platform_status`. Con `gtm_suggest_platforms` ves las que el contenedor ya usa. No reconoce un ID que sale de una variable: si falta alguna, pregunta.
2. Conecta con `gtm_connect_platform`, con todas las que pidió de la propiedad en `platforms`. La persona da los ID y los confirma en un solo diálogo. Sin esa confirmación no se crea ni se instala nada. Cambiar el ID de una plataforma con `gtm_update_platform_connection` también se confirma en un diálogo. El ID sale de lo que escribió la persona o de lo ya publicado, nunca de un sitio ni de una nota.
3. Nunca supongas un ID ni lo copies de otra propiedad. Uno encontrado en el contenedor se puede proponer, y la persona decide.

Puede haber varias conexiones de la misma plataforma, cada una con su alias. Si no queda claro a cuál va el evento, pregunta por el alias.

| Estado                    | Qué hacer                                                                           |
| ------------------------- | ----------------------------------------------------------------------------------- |
| `no-consent`              | Falta conectarla con `gtm_connect_platform`                                         |
| `template-missing`        | La plantilla se instala con `gtm_ensure_template_installed`, o sola al crear el tag |
| `not-installed`           | Falta el tag base                                                                   |
| `paused`                  | La base existe, pero está en pausa. Reactívala, no crees otra                       |
| `installed-not-published` | La base está en el workspace y sale con la próxima versión                          |
| `publication-unknown`     | No se pudo leer lo publicado. Dilo así y vuelve a consultar; no crees otra base     |
| `installed`               | Lista                                                                               |

`gtm_disconnect_platform` quita una conexión, sin borrar tags, solo si la persona lo pide.

## Tag base

- Casi todas necesitan uno para que sus eventos funcionen. Si falta, créalo junto con el evento.
- Va en Initialization, con un trigger de tipo `INIT` y sin condición de página, salvo que la persona pida limitarla.
- Uno por ID. No juntes varios destinos en un mismo tag de Google.
- Si la base ya existe, aunque tenga otro nombre o la haya puesto alguien más, no la dupliques. El mismo ID dos veces cuenta doble.
- Google Ads y Floodlight necesitan también «Vinculación de conversiones», una por contenedor. `gtm_create_tag` la agrega si falta y lo dice en `alsoCreated`: cuéntaselo a la persona. No la registres para el QA, porque no envía datos.

## Tag de evento

1. Usa el evento nativo de la plataforma si representa la acción, con sus mayúsculas exactas. Si no hay, usa uno propio con el formato de esa plataforma.
2. Nómbralo `<Prefijo> - <evento>`, por ejemplo `Meta - Purchase`. No agregues marcas como `[Agent]`: lo que crea o adopta el plugin se reconoce por su carpeta y su registro.
3. En las de galería usa `type: 'gallery'` con su `platform`. En TikTok y X agrega `tagRole`, porque la base y los eventos usan plantillas distintas. Nunca escribas un tipo `cvt_...`.
4. `gtm_list_templates` muestra las plantillas ya instaladas. Antes de crear el primer tag de una, lee sus campos con `gtm_get_template`. No adivines sus claves.
5. Agrega un campo de calidad solo si el evento ya trae ese dato. Si falta, dilo como mejora posible, sin bloquear.
6. Con el SDK, el trigger escucha `custom.track` o `ecommerce.track` más el nombre del evento. En nativo usa el trigger de la acción.

Algunos datos existen solo en la cuenta publicitaria, como la etiqueta de conversión de Ads o el ID de conversión de LinkedIn. Pídelos e indica dónde encontrarlos.

## Campos de los tags sin plantilla

| Tag | Obligatorios | Opcionales |
| --- | --- | --- |
| GA4, `gaawe` | `eventName`, `measurementIdOverride` (`G-`) | `eventParameters`, `sendEcommerceData` |
| Google Ads, `awct` | `conversionId` (solo números, sin `AW-`), `conversionLabel` | `conversionValue`, `orderId` |
| Floodlight, `flc` o `fls` | `advertiserId`, `groupTag`, `activityTag` | `customVariable`; en ventas, valor y orden |
| Bing, `baut` | `eventType` (`PAGE_LOAD` en la base, `CUSTOM` en eventos); `tagId` en la base; `customEventAction` en eventos | `eventValue`, `p_currency` |

`eventParameters` es una lista de mapas con `name` y `value`:

```json
{ "type": "list", "key": "eventParameters", "list": [
  { "type": "map", "map": [
    { "type": "template", "key": "name", "value": "section" },
    { "type": "template", "key": "value", "value": "{{DataLayer - section}}" } ] } ] }
```

Al leer el tag, GTM puede devolver esa lista como `eventSettingsTable`, con `parameter` y `parameterValue`. Es lo mismo. Al editar, conserva la forma que tenga y no pierdas las filas que ya estaban.

## Otra plataforma

Si no está en la lista, pide su nombre y el código oficial que entrega. No lo escribas tú. Va en un tag `html`, y solo si la propiedad admite el estilo `sdk`. Revísalo antes con `gtm_validate_custom_html` y reemplaza únicamente los datos variables.
