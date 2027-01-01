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

Para saber rápido si el workspace compila, sin probar nada, usa `gtm_quick_preview_check`. Para ver qué salió en una sesión del navegador, `browser_get_network_calls`.

`gtm_run_qa` admite 200 por llamada. Si son más, parte en lotes; nunca omitas `itemIds` para esquivar un tope.

`gtm_run_qa` crea una versión de prueba, la abre en un navegador y repite la acción. Reintenta solo si la prueba no envió nada real al sitio. Los envíos a las plataformas se leen y se detienen, así que no ensucian los informes.

| Resultado         | Qué hacer                                                                                      |
| ----------------- | ---------------------------------------------------------------------------------------------- |
| `approved`        | Está listo para una versión                                                                    |
| `in_review`       | Falló. Lee el motivo, corrige la causa y vuelve a correr                                       |
| `manual_required` | No se pudo comprobar: el sitio la bloqueó o no se vio el envío. Sigue [blocked.md](blocked.md) |

- Corrige según el motivo. Repetir sin cambiar nada no lo resuelve.
- Si el selector ya no aparece, búscalo otra vez en el sitio. Si falta un dato, revisa su fuente. Si el evento llega y la plataforma no lo recibe, revisa el trigger, las variables y la base.
- Después de dos correcciones sin éxito, detente. Cuenta qué probaste y qué ves.
- Cambiar algo aprobado obliga a probarlo de nuevo.
- Nunca cambies la prueba para que pase. Se cambia solo si estaba mal planteada, y se dice.
