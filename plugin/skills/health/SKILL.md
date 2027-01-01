---
name: health
description: Revisa la salud de la medición. Compara en GA4 los eventos que la persona eligió vigilar con el período anterior, explica qué dejó de llegar, qué bajó y desde cuándo, prueba en el sitio los eventos publicados y avisa qué sitios tienen una versión anterior del SDK. Úsala para saber si los eventos funcionan, entender una caída o subida, o ver una tendencia. Para revisar cómo está armado el contenedor o qué falta medir está audit.
argument-hint: "[propiedad o evento] [días]"
allowed-tools: Read(${CLAUDE_PLUGIN_ROOT}/skills/**), mcp__plugin_gtm-tracking_gtm__gtm_list_properties, mcp__plugin_gtm-tracking_gtm__gtm_monitor_events, mcp__plugin_gtm-tracking_gtm__gtm_get_event_trend, mcp__plugin_gtm-tracking_gtm__gtm_list_publications, mcp__plugin_gtm-tracking_gtm__gtm_query_catalog, mcp__plugin_gtm-tracking_gtm__gtm_set_monitored_events, mcp__plugin_gtm-tracking_gtm__gtm_list_sdk_updates, mcp__plugin_gtm-tracking_gtm__gtm_validate_catalog_events, mcp__plugin_gtm-tracking_gtm__gtm_get_client_context, mcp__plugin_gtm-tracking_gtm__gtm_list_pending_items, mcp__plugin_gtm-tracking_gtm__gtm_review_changes
---

# Salud de la medición

Si todavía no está en la conversación, carga la skill `gtm-tracking:tracking`: trae las reglas comunes. Lee su referencia `health.md` antes de responder, y `testing.md` si vas a probar en el sitio.

Pedido de la persona: $ARGUMENTS

Pide una vez y entrega. Sigue «Cuándo preguntar» de la skill común: lo que dicen el mensaje, GTM, el sitio, GA4 o las notas no se pregunta, y lo que falte va en un solo mensaje con la opción recomendada. Para decidir sin preguntar, mira [`interview-health.md`](../tracking/references/interview-health.md).

El monitoreo revisa solo los eventos de `monitoring.md`, no todo el catálogo. Si no hay ninguno, no preguntes antes de revisar: mira los publicados con `gtm_query_catalog`, pruébalos en el sitio como se indica abajo, sin consultar la tendencia uno por uno, y di que la llegada a GA4 no se revisó porque no hay eventos elegidos. Solo si algo falla, propón en una línea vigilar los pocos que sostienen el negocio. Agrégalos con `gtm_set_monitored_events` solo si la persona lo pide: con todo el catálogo, una caída importante se perdería entre avisos.

1. Llama a `gtm_monitor_events`. Sin propiedad, resume todas. El período es de 7 días; admite también 14 y 28. Si piden otro, usa el más cercano y dilo.
2. Si preguntó por un evento, usa `gtm_get_event_trend`, esté o no en la lista. Si no está y algo va mal, menciona en una línea que puede agregarlo.
3. Empieza por lo que necesita atención: salud, variación, desde cuándo, último dato y qué hacer. Lo sano va en una línea.
4. Di hasta qué día hay datos completos. GA4 tarda hasta 48 horas, así que un día sin terminar de procesar no es una caída.
5. Ante una caída clara, busca la causa: compara la fecha con las versiones publicadas y prueba el evento en el sitio, como se indica abajo.
6. `notPublished` son eventos elegidos que no están publicados y `paused`, los que están en pausa: trátalos como una caída, salvo que los hayan quitado o pausado a propósito.
7. Di lo que no se pudo revisar, como una propiedad sin GA4 vinculado.

## Versión del SDK

Llama a `gtm_list_sdk_updates` junto con el monitoreo: sin propiedad si la revisión es de todas, con ella si es de una. Menciona en una línea al final las propiedades atrasadas con su nivel y su motivo, primero las recomendadas, sin preguntar. Si todas están al día, va en la línea de lo sano. Una versión anterior no es una falla: el sitio sigue midiendo.

Si hay eventos caídos y también versiones nuevas, primero va la caída.

## Probar en el sitio

Sirve para confirmar que un evento publicado funciona hoy, lo vigiles o no.

1. Usa `gtm_validate_catalog_events`, con `tagIds` si pidió solo algunos. Prueba lo que está publicado, sin cambiar nada.
2. Córrelas sin preguntar y sin pedir datos. Ningún envío al sitio sale: un evento que dependa de un envío real queda para revisar a mano.
3. Lo que viene en `withoutTest` no se comprobó: dilo y menciona que se le puede crear una prueba con `/gtm-tracking:manage`.
4. Un resultado bloqueado o sin correr no es un aprobado.
5. Si `reason` dice que el envío al sitio se contestó con un éxito simulado, dilo: no comprueba que el sitio lo acepte.

## Al terminar

No inventes una causa. Si los datos no alcanzan, dilo y propón cómo comprobarlo. Publicar es de `/gtm-tracking:publish`: no publiques ni reviertas por otro medio.

Si la persona quiere una revisión diaria, cuéntale que puede programar este comando en Claude Code. El plugin no envía alertas por su cuenta.
