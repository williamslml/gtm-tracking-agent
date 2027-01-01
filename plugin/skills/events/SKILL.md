---
name: events
description: Consulta los eventos publicados en Google Tag Manager, con sus datos, plataformas, estado e historial, y exporta la documentación. Mantiene Knowledge, el vocabulario de eventos y parámetros. Úsala para saber qué se mide, dónde, desde cuándo o qué significa un parámetro. Para saber si los eventos llegan a GA4 está health.
argument-hint: "[propiedad, evento o búsqueda]"
allowed-tools: Read(${CLAUDE_PLUGIN_ROOT}/skills/**), mcp__plugin_gtm-tracking_gtm__gtm_list_properties, mcp__plugin_gtm-tracking_gtm__gtm_query_catalog, mcp__plugin_gtm-tracking_gtm__gtm_get_knowledge, mcp__plugin_gtm-tracking_gtm__gtm_list_publications, mcp__plugin_gtm-tracking_gtm__gtm_list_pending_items, mcp__plugin_gtm-tracking_gtm__gtm_update_catalog_description, mcp__plugin_gtm-tracking_gtm__gtm_save_catalog, mcp__plugin_gtm-tracking_gtm__gtm_export_catalog, mcp__plugin_gtm-tracking_gtm__gtm_save_knowledge_event, mcp__plugin_gtm-tracking_gtm__gtm_save_knowledge_parameter, mcp__plugin_gtm-tracking_gtm__gtm_review_changes
---

# Eventos publicados

Si todavía no está en la conversación, carga la skill `gtm-tracking:tracking`: trae las reglas comunes.

Pedido de la persona: $ARGUMENTS

Pide una vez y entrega. Sigue «Cuándo preguntar» de la skill común: lo que dicen el mensaje, GTM, el sitio, GA4 o las notas no se pregunta, y lo que falte va en un solo mensaje con la opción recomendada. Para decidir sin preguntar, mira [`interview-events.md`](../tracking/references/interview-events.md).

Sin pedido, resume lo publicado: cuántos eventos hay por propiedad y cuáles necesitan atención.

## Consultar

- Usa `gtm_query_catalog` con los filtros del pedido: propiedad, estado, fechas, búsqueda o descripciones que faltan. Si hay más de una página, sigue con `offset` antes de dar un total.
- Empieza por lo que tiene problemas, según su salud (`health`). Para cada evento di qué mide, dónde, con qué datos y a qué plataformas llega.
- Cada evento tiene un estado: Activo, Pausado, Eliminado o Pendiente. `stateSince` es desde cuándo; si está vacío, di que no se sabe.
- El catálogo muestra lo publicado. Pendiente es lo aprobado que falta publicar, y su fila muestra lo que el sitio tiene hoy. Lo que sigue sin aprobar en el workspace no sale: léelo con `gtm_list_pending_items` y cuéntalo aparte.
- Para el historial, usa `gtm_list_publications`. Aclara que cubre lo que vio el plugin y que el historial completo está en GTM.
- Que un evento esté publicado no prueba que llegue. Si la pregunta es esa, sigue con `/gtm-tracking:health`.

## Documentar

- Completa las descripciones de los datos con `gtm_update_catalog_description`, un parámetro por vez: un texto corto sobre lo que significa en ese evento. La de un evento propio va con `gtm_save_knowledge_event`. Los que no se puedan saber quedan sin descripción: lístalos al final.
- Para guardar el catálogo completo usa `gtm_save_catalog`: deja al día `catalog.md` en la carpeta del cliente. Di dónde quedó y qué propiedades no se pudieron leer.
- Para guardar solo una parte, usa `gtm_export_catalog` con sus filtros. Cada informe queda en la carpeta de su cliente: si es de todos, hay uno por cliente.
- En la carpeta de notas todo es `.md`. Si piden Excel o CSV, dilo y ofrece el `.md`.

## Knowledge

- Consúltalo con `gtm_get_knowledge`.
- Agrega o cambia con `gtm_save_knowledge_event` y `gtm_save_knowledge_parameter`. Busca antes si ya hay uno equivalente.
- Los eventos de ecommerce de GA4 mantienen su nombre.
- Borra con `gtm_delete_knowledge_event` o `gtm_delete_knowledge_parameter` solo si lo pide. Knowledge no cambia lo publicado.

Publicar es de `/gtm-tracking:publish`: no publiques ni reviertas por otro medio.
