# Pruebas

## Registrar

Registra cada tag que crees o cambies con `gtm_register_pending_item`, también después de una corrección. Registra el tag, no su trigger ni su variable. Lo que no se registra no llega a la versión.

`qaSpec` dice cómo probarlo:

| Campo | Uso |
| --- | --- |
| `baseUrl` | Una página real dentro del alcance |
| `taggingStyle` | `sdk` o `native` |
| `interactions` | Lo que hace una persona: `goto`, `click`, `fill`, `wait`. `advance` adelanta el reloj del SDK, para probar un vencimiento sin esperarlo. `fill` también elige en una lista desplegable. Vacío si basta con abrir la página |
| `viewport` | `desktop` (por defecto) o `mobile`. `mobile` emula un teléfono: pantalla, táctil y agente de usuario |
| `simulate` | Respuestas del servidor que la prueba simula, hasta 10: el pedido que coincide no llega a él y el que no coincide sí |
| `expectedEvent` | Con el SDK, el nombre del evento. En nativo va vacío, salvo que el sitio envíe ese evento |
| `eventConfig` | Solo con el SDK: la misma configuración que pasó la prueba previa |
| `platformExpectations` | Qué tiene que recibir la plataforma: `platform`, `event`, `accountId`, `params` |
| `networkMatchAll` | Alternativa: fragmentos que deben viajar juntos en el envío |
| `expectHits` | Cuántos envíos se esperan. Úsalo si importa que no se repita. Sin `expectedEvent` cuenta los envíos a la plataforma |

- Un evento nativo necesita `platformExpectations` con `event`, o `networkMatchAll`. Que cargue la base no prueba el evento.
- Un tag de plataforma, también con el SDK, necesita ver su envío: agrega `platformExpectations`. Que el evento esté en el dataLayer no prueba que el tag dispare.
- Los fragmentos de `networkMatchAll` llevan clave y valor, como `en=compra`, y tienen que aparecer en el mismo envío.
- En `platformExpectations`, Bing se llama `bing_uet`.
- Un tag base no envía un evento propio: usa `platformExpectations` con su `platform` y `accountId`, o `networkMatch` con el dominio al que envía. El de Google Tag Manager no sirve.
- La prueba tiene que buscar lo que envía ese tag, en su plataforma. En `event` va:

  | Plataforma | `event` |
  | --- | --- |
  | GA4, Meta, TikTok, Bing | El nombre del evento, igual que en el tag |
  | Google Ads | La etiqueta de conversión, no `conversion`. Remarketing (`sp`) no la lleva: usa `accountId` |
  | Floodlight | La etiqueta de actividad (`cat`) |
  | LinkedIn | El ID de conversión |
  | X | El ID del evento de conversión, si el tag lo lleva |

- Con el SDK, el tag que registra el evento necesita `eventConfig`.
- El `eventConfig` de la prueba es el mismo que lleva el tag: la prueba aprueba solo si esa configuración envió el evento. Cada evento usa un `id` propio.
- Si el alcance tiene excepciones, prueba también una página donde no debe medir, con `browser_preview_event_config`. Lo esperado ahí es que no aparezca.
- Rellena formularios con datos ficticios. Una prueba con efectos se acuerda antes, como dice el límite 6 de la skill `tracking`. Nunca uses una tarjeta real.

Describe los parámetros nuevos en `parameterDescriptions`, con una frase cada uno.

## Correr

`gtm_run_qa` crea una versión de prueba, la abre en un navegador y repite la acción. Reintenta solo si la prueba no envió nada real al sitio. Los envíos a las plataformas se leen y se detienen, así que no ensucian los informes.

| Resultado         | Qué hacer                                                                   |
| ----------------- | --------------------------------------------------------------------------- |
| `approved`        | Está listo para una versión                                                 |
| `in_review`       | Falló. Lee el motivo, corrige la causa y vuelve a correr                    |
| `manual_required` | No se pudo comprobar: el sitio la bloqueó o no se vio el envío. Sigue abajo |
| `paused`          | No se prueba mientras el tag esté pausado                                   |

- Corrige según el motivo. Repetir sin cambiar nada no lo resuelve.
- Si el selector ya no aparece, búscalo otra vez en el sitio. Si falta un dato, revisa su fuente. Si el evento llega y la plataforma no lo recibe, revisa el trigger, las variables y la base.
- Después de dos correcciones sin éxito, detente. Cuenta qué probaste y qué ves.
- Cambiar algo aprobado obliga a probarlo de nuevo.
- Nunca cambies la prueba para que pase. Se cambia solo si estaba mal planteada, y se dice.

## El QA no pudo comprobarlo

Lo más común es que el sitio haya bloqueado la prueba.

También queda en `manual_required` si el sitio carga GTM desde su propio dominio: la vista previa automática no se aplica y se habría probado lo publicado. Comprueba primero que la página tenga ese contenedor.

Si el motivo empieza con «Sin comprobar», la página llamó al píxel, pero no se vio salir el envío. No es un bloqueo ni un fallo confirmado: que la persona lo mire en la vista previa. Si sale, se aprueba a mano; si no sale, revisa el tag y vuelve a probar.

Un error «No se puede confirmar quién envió el evento» también deja `manual_required`, pero no es un bloqueo: revisa el `id` y el `eventConfig` contra el tag, y la versión del SDK del sitio. No lo apruebes a mano sin ver en la vista previa que disparó ese tag.

No insistas, no cambies de navegador ni intentes evitar el bloqueo. Tampoco resuelvas un CAPTCHA.

**Si bloquea al buscar el elemento**, pide una dirección de pruebas sin protección o que la persona copie el HTML del elemento desde su navegador. Un selector sacado de ahí queda sin comprobar, y hay que decirlo.

**Si bloquea el QA**, la persona lo comprueba con la vista previa de GTM. Dale estos pasos con los nombres reales:

1. Abrir el contenedor en Google Tag Manager y entrar a **Versiones**.
2. Abrir la versión `agent-qa-…` que creó la prueba y elegir **Vista previa** en su menú. No elegir Publicar.
3. Escribir la dirección de la página y conectar.
4. Hacer la acción en el sitio.
5. Volver a Tag Assistant y revisar que el tag figure entre los activados, una sola vez y con sus datos.

La vista previa sí envía datos a las plataformas. Avísalo antes si la acción es una compra o un registro.

Cuando la persona diga que lo vio funcionar, llama a `gtm_approve_blocked_qa` con todos los que comprobó de esa propiedad en `itemIds`. Se abre un solo diálogo, con cada prueba, donde ella escribe qué comprobó. No llames a esa herramienta por tu cuenta ni la uses para una prueba que falló: es solo para lo que no se pudo comprobar.
