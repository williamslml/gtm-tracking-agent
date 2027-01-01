<!-- Generado por scripts/generate-references.mjs. No lo edites a mano. -->

# Plataformas de destino

Base, plantilla, datos y nombres de cada plataforma. Todas las bases se activan en Initialization. `gallery` es el valor de `type`: el tipo real lo resuelve el servidor. Los campos de calidad se usan solo si el evento ya trae ese dato.

| Plataforma | `platform` | Base (`type`) | Prefijo del ID | `type` de los eventos | Plantilla de la galería |
| --- | --- | --- | --- | --- | --- |
| Google Analytics 4 | `ga4` | «GA4 - Base» (`googtag`) | `G-` | `gaawe` | no usa |
| Google Ads | `google_ads` | «Ads - Base» (`googtag`) y «Vinculación de conversiones» (`gclidw`) | `AW-` | `awct` o `sp` | no usa |
| Floodlight (Campaign Manager 360) | `floodlight` | «Floodlight - Base» (`googtag`) y «Vinculación de conversiones» (`gclidw`) | `DC-` | `flc` o `fls` | no usa |
| Meta (Facebook) Pixel | `meta` | «Meta - Base» (`gallery`) |  | `gallery` | `facebook/GoogleTagManager-WebTemplate-For-FacebookPixel` |
| TikTok Pixel | `tiktok` | «TikTok - Base» (`gallery`) |  | `gallery` | base `luratic/TikTok` (revisión fija `3f36477a`); eventos `tiktok/gtm-template-pixel` |
| Bing / Microsoft UET | `bing` | «Bing - Base» (`baut`) |  | `baut` | no usa |
| Microsoft Clarity | `clarity` | «Clarity - Base» (`gallery`) |  | no tiene | `microsoft/clarity-gtm-template` |
| LinkedIn | `linkedin` | «LinkedIn - Base» (`gallery`) |  | `gallery` | `linkedin/linkedin-gtm-community-template` |
| X/Twitter Ads | `x_ads` | «X - Base» (`gallery`) |  | `gallery` | base `twitter/google-tag-manager-base-tag`; eventos `twitter/google-tag-manager-event-tag` |
| Otra plataforma | `custom` | no lleva |  | `html` | no usa |

El `platform` `custom` es solo la convención para una plataforma que no está en la lista: no se conecta con `gtm_connect_platform` y su tag es de tipo `html`.

## Índice

- Detalle

## Detalle

### Google Analytics 4 (`ga4`)

- Datos para la base: Measurement ID, formato `G-XXXXXXXXXX`.
- Nombre del evento en el tag: campo de texto "eventName"
- Prefijo del nombre del tag: `GA4`. Eventos propios en snake_case.

| Campo de calidad | Para qué | Dato que lo alimenta |
| --- | --- | --- |
| currency | ISO 4217; obligatorio en `purchase`/`refund` cuando hay `value`. | `currency` |
| value | Monto del evento (`price * quantity`). | `value` |
| transaction_id | ID único de la transacción; evita duplicados. | `transaction_id` |
| items | Items del evento (obligatorio en `purchase`). | `items` |
| coupon | Cupón aplicado. | `coupon` |

### Google Ads (`google_ads`)

- Datos para la base: ID de conversión, formato `AW-XXXXXXXXX`.
- Datos por cada evento: Conversion label, formato `AbCdEfGhIj-KLmNoPqRs`.
- Nombre del evento en el tag: no lleva (La conversión se identifica por su ID y conversion label, no por un nombre.)
- Prefijo del nombre del tag: `Google Ads`. Eventos propios en PascalCase.

| Campo de calidad | Para qué | Dato que lo alimenta |
| --- | --- | --- |
| conversionValue | Valor de la conversión (si falta, GTM manda `0`). | `value` |
| currency | Moneda del valor. | `currency` |
| orderId | Transaction ID para deduplicar. | `transaction_id` |

### Floodlight (Campaign Manager 360) (`floodlight`)

- Datos para la base: Advertiser ID, formato `1234567`.
- Datos por cada evento: Activity group tag, formato `ventas0`; Activity tag, formato `compr0`.
- Nombre del evento en el tag: no lleva (La conversión se identifica por group tag + activity tag, no por un nombre.)
- Prefijo del nombre del tag: `Floodlight`. Eventos propios en PascalCase.

| Campo de calidad | Para qué | Dato que lo alimenta |
| --- | --- | --- |
| value (Revenue) | Solo Sales: revenue de la conversión. | `value` |
| orderId | Solo Sales: ID de la orden. | `transaction_id` |
| quantity | Solo Sales con conteo "items sold". | `quantity` |

### Meta (Facebook) Pixel (`meta`)

- Datos para la base: Pixel ID, formato `123456789012345`.
- Nombre del evento en el tag: campo "eventName": nativo en "standardEventName", evento custom en "customEventName" (texto libre) o en "variableEventName" (variable)
- Prefijo del nombre del tag: `Meta`. Eventos propios en PascalCase.

| Campo de calidad | Para qué | Dato que lo alimenta |
| --- | --- | --- |
| objectPropertyList: value | Valor de la conversión. | `value` |
| objectPropertyList: currency | Moneda del valor. | `currency` |
| objectPropertyList: contents / content_ids | Productos del evento (catálogos Advantage+). | `items` |
| objectPropertyList: num_items | Cantidad de items. | `quantity` |
| objectPropertyList: search_string | Término buscado. | `search_term` |

### TikTok Pixel (`tiktok`)

- Datos para la base: Pixel ID, formato `CXXXXXXXXXXXXXXXXXXX`.
- Nombre del evento en el tag: campo "event": los nativos son valores del select; un evento custom NO tiene campo de texto, así que primero crea la constante "TikTok - Evento" (gtm_create_variable, type 'c') y referénciala como {{...}}
- Prefijo del nombre del tag: `TikTok`. Eventos propios en PascalCase.

| Campo de calidad | Para qué | Dato que lo alimenta |
| --- | --- | --- |
| contents / value / currency | Datos del evento de ecommerce. | `value` |
| contents[].content_id / quantity | Productos y cantidades. | `items` |

### Bing / Microsoft UET (`bing`)

- Datos para la base: UET Tag ID, formato `123456789`; Nombre de la cola de UET (opcional), formato `uetq (el estándar)`.
- Datos por cada evento: Event action (eventos custom), formato `RegistroExitoso`.
- Nombre del evento en el tag: campo de texto "customEventAction"
- Prefijo del nombre del tag: `Microsoft`. Eventos propios en PascalCase.

| Campo de calidad | Para qué | Dato que lo alimenta |
| --- | --- | --- |
| eventValue | Valor del evento de conversión. | `value` |
| p_currency | Moneda del valor. | `currency` |

### Microsoft Clarity (`clarity`)

- Datos para la base: Project ID, formato `abcdefghij`.
- Nombre del evento en el tag: no lleva (Clarity no tiene tags de evento: solo la base.)
- No tiene tags de evento: solo la base con el project ID. No se le pide ningún parámetro extra.

### LinkedIn (`linkedin`)

- Datos para la base: Partner ID, formato `1234567`.
- Datos por cada evento: ID de conversión, formato `12345678`.
- Nombre del evento en el tag: no lleva (La conversión se identifica por su ID, no por un nombre.)
- Prefijo del nombre del tag: `LinkedIn`. Eventos propios en PascalCase.
- La conversión se identifica por su conversion ID y el valor se configura en Campaign Manager: no se le pasan parámetros del dataLayer.

### X/Twitter Ads (`x_ads`)

- Datos para la base: Pixel ID, formato `o1a2b3c4d5`.
- Datos por cada evento: ID de evento de conversión, formato `tw-o1a2b3c4d5-6e7f8g`.
- Nombre del evento en el tag: no lleva (El evento se identifica por su ID de conversión de Ads Manager (`event_id`/`conversion_id`), no por un nombre libre.)
- Prefijo del nombre del tag: `X`. Eventos propios en PascalCase.
- Campos declarados por la plantilla oficial "Twitter Event Pixel".

| Campo de calidad | Para qué | Dato que lo alimenta |
| --- | --- | --- |
| value | Valor de la conversión. | `value` |
| currency | Moneda ISO-4217 del valor. | `currency` |
| contents | Lista de productos para ecommerce (`content_id`, `num_items`, `content_price`). | `contents` |
| description | Descripción libre del evento. | `description` |
| search_string | Término buscado, para eventos de búsqueda. | `search_string` |

### Otra plataforma (`custom`)

- Datos para la base: Nombre de la plataforma, formato `Pinterest`.
- Nombre del evento en el tag: campo de texto "eventName"
- Prefijo del nombre del tag: `Custom`. Eventos propios en PascalCase.
- Depende del script que dé el usuario: el agente lee lo que el snippet espera y solo usa los datos que existan en el dataLayer.
