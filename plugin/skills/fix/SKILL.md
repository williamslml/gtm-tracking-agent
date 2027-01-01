---
name: fix
description: Corrige la medición que falla en Google Tag Manager. Busca por qué un evento, tag o píxel dejó de llegar, llega duplicado o trae datos equivocados, cambia lo mínimo y lo vuelve a probar en el sitio. Úsala cuando algo que ya existe no funciona, cuando falla una prueba, o para resolver un hallazgo de la auditoría o una caída del monitoreo.
argument-hint: "[qué está fallando]"
allowed-tools: Read(${CLAUDE_PLUGIN_ROOT}/skills/**), mcp__plugin_gtm-tracking_gtm__gtm_list_properties, mcp__plugin_gtm-tracking_gtm__gtm_get_client_context, mcp__plugin_gtm-tracking_gtm__gtm_record_client_note, mcp__plugin_gtm-tracking_gtm__gtm_list_sdk_updates, mcp__plugin_gtm-tracking_gtm__gtm_get_container_roles, mcp__plugin_gtm-tracking_gtm__gtm_detect_tagging_style, mcp__plugin_gtm-tracking_gtm__gtm_get_or_create_active_workspace, mcp__plugin_gtm-tracking_gtm__gtm_create_isolated_workspace, mcp__plugin_gtm-tracking_gtm__gtm_get_workspace_status, mcp__plugin_gtm-tracking_gtm__gtm_sync_workspace, mcp__plugin_gtm-tracking_gtm__gtm_list_workspace_elements, mcp__plugin_gtm-tracking_gtm__gtm_find_entity_by_name, mcp__plugin_gtm-tracking_gtm__gtm_scan_existing_container, mcp__plugin_gtm-tracking_gtm__gtm_check_impact, mcp__plugin_gtm-tracking_gtm__gtm_get_knowledge, mcp__plugin_gtm-tracking_gtm__gtm_save_knowledge_event, mcp__plugin_gtm-tracking_gtm__gtm_list_event_contracts, mcp__plugin_gtm-tracking_gtm__gtm_record_event_contract, mcp__plugin_gtm-tracking_gtm__gtm_get_platform_status, mcp__plugin_gtm-tracking_gtm__gtm_list_platform_connections, mcp__plugin_gtm-tracking_gtm__gtm_suggest_platforms, mcp__plugin_gtm-tracking_gtm__gtm_connect_platform, mcp__plugin_gtm-tracking_gtm__gtm_list_templates, mcp__plugin_gtm-tracking_gtm__gtm_get_template, mcp__plugin_gtm-tracking_gtm__gtm_ensure_template_installed, mcp__plugin_gtm-tracking_gtm__gtm_enable_built_in_variables, mcp__plugin_gtm-tracking_gtm__gtm_create_variable, mcp__plugin_gtm-tracking_gtm__gtm_create_trigger, mcp__plugin_gtm-tracking_gtm__gtm_create_tag, mcp__plugin_gtm-tracking_gtm__gtm_update_tag, mcp__plugin_gtm-tracking_gtm__gtm_update_trigger, mcp__plugin_gtm-tracking_gtm__gtm_update_variable, mcp__plugin_gtm-tracking_gtm__gtm_discard_changes, mcp__plugin_gtm-tracking_gtm__gtm_organize_folder, mcp__plugin_gtm-tracking_gtm__gtm_pause_tag, mcp__plugin_gtm-tracking_gtm__gtm_unpause_tag, mcp__plugin_gtm-tracking_gtm__gtm_delete_elements, mcp__plugin_gtm-tracking_gtm__gtm_validate_custom_html, mcp__plugin_gtm-tracking_gtm__gtm_get_sdk_status, mcp__plugin_gtm-tracking_gtm__gtm_update_tracking_sdk, mcp__plugin_gtm-tracking_gtm__gtm_check_tracking_sdk, mcp__plugin_gtm-tracking_gtm__gtm_register_pending_item, mcp__plugin_gtm-tracking_gtm__gtm_list_pending_items, mcp__plugin_gtm-tracking_gtm__gtm_get_pending_item, mcp__plugin_gtm-tracking_gtm__gtm_run_qa, mcp__plugin_gtm-tracking_gtm__gtm_quick_preview_check, mcp__plugin_gtm-tracking_gtm__browser_find_element, mcp__plugin_gtm-tracking_gtm__browser_observe_page, mcp__plugin_gtm-tracking_gtm__browser_preview_event_config, mcp__plugin_gtm-tracking_gtm__browser_screenshot, mcp__plugin_gtm-tracking_gtm__browser_get_datalayer, mcp__plugin_gtm-tracking_gtm__browser_get_network_calls, mcp__plugin_gtm-tracking_gtm__gtm_query_catalog, mcp__plugin_gtm-tracking_gtm__gtm_start_correction, mcp__plugin_gtm-tracking_gtm__gtm_get_event_trend, mcp__plugin_gtm-tracking_gtm__gtm_validate_catalog_events, mcp__plugin_gtm-tracking_gtm__gtm_review_changes, mcp__plugin_gtm-tracking_gtm__gtm_open_requirement, mcp__plugin_gtm-tracking_gtm__gtm_get_requirement, mcp__plugin_gtm-tracking_gtm__gtm_list_publications, mcp__plugin_gtm-tracking_gtm__gtm_explain_rollback, mcp__plugin_gtm-tracking_gtm__gtm_ensure_tracking_sdk_installed, mcp__plugin_gtm-tracking_gtm__gtm_migrate_tracking_sdk, mcp__plugin_gtm-tracking_gtm__gtm_update_platform_connection, mcp__plugin_gtm-tracking_gtm__gtm_approve_blocked_qa
---

# Corregir

Si todavía no está en la conversación, carga la skill `gtm-tracking:tracking`: trae las reglas comunes. De sus referencias, lee `changes.md` y `testing.md`; `health.md` si el problema viene de una auditoría o del monitoreo, `events.md` si parece un duplicado, `containers.md` si es del SDK o de dos propiedades, y `standard.md` si hay que rehacer el evento.

Pedido de la persona: $ARGUMENTS

Sin pedido, usa la falla que ya esté en la conversación. Si no hay ninguna, busca pruebas que fallaron con `gtm_list_pending_items` y pregunta qué está fallando.

Si lo que pide no existe todavía, o funciona y solo quiere que sea distinto, sigue con `/gtm-tracking:manage`.

## Encontrar la causa

Lee lo que ya se sabe del cliente con `gtm_get_client_context`: una limitación anotada puede explicar la falla, y el mapa (`part: 'map'`) dice quién genera y quién envía ese evento. Mira también `gtm_list_sdk_updates`: si el evento usa el SDK y una versión nueva corrige justo eso, actualizarlo es parte de la corrección. Reúne después la evidencia, según de dónde venga el problema:

- **Un evento publicado.** Encuéntralo con `gtm_query_catalog` y mira lo que llega a GA4 con `gtm_get_event_trend`. Cuando vayas a corregir, abre la corrección con `gtm_start_correction`, hasta 10 por vez: devuelve además su última prueba. Repite la prueba en el sitio con `gtm_validate_catalog_events`.
- **Un cambio sin publicar que no pasó la prueba.** Lee el motivo con `gtm_get_pending_item`.
- **Un hallazgo de la auditoría.** Comprueba que siga ahí y qué más usa ese tag, trigger o variable.

Compara lo configurado con lo que muestra hoy el sitio. Si el evento depende de un dato guardado, de un pedido de red o de un mensaje, mira con `browser_observe_page` si esa señal sigue ocurriendo. No supongas que es el selector: puede ser la página, el dato, el consentimiento, el tag de la plataforma o un cambio publicado hace poco.

Si no encuentras la causa, dilo con lo que comprobaste y no cambies nada.

## Aplicar la corrección

1. Con la causa comprobada, y si la persona pidió corregirla, hazlo sin pedir permiso. Pregunta antes si la corrección deja sin medir algo que hoy funciona. Con varias fallas, corrige las que no lo necesitan y junta las demás preguntas en un mensaje.
2. Pide el workspace con `gtm_get_or_create_active_workspace`.
3. Si el tag es de otra persona, dile que quedará a cargo del plugin y pasará por su QA. Incorpóralo con `gtm_adopt_entity` solo si pidió corregirlo.
4. Abre el requerimiento de la corrección con `gtm_open_requirement`, sin preguntar, o retoma con su `requirementId` el que siga sin publicar y creó lo que falla (`gtm_get_requirement`). Cambia lo mínimo que resuelve la causa, con `gtm_update_tag`, `gtm_update_trigger` o `gtm_update_variable` como dice `changes.md`. Conserva los parámetros, las condiciones y las excepciones que ya estaban. Mira antes qué se afecta y dilo. Si es una pieza que comparten otros eventos, pruébalos antes de cambiarla y otra vez después.
5. Si hay duplicados, confirma primero que lo sean (`events.md`), pausa la copia y di cuál quedó y por qué. Bórrala solo si la persona lo pide, con `gtm_delete_elements`.
6. Registra el tag con `gtm_register_pending_item`, con ese `requirementId`, y prueba con `gtm_run_qa`, que deja la evidencia, solo con lo que registró esta corrección. Después de dos intentos sin éxito, detente y cuenta qué probaste.

Si no hay nada que cambiar en GTM, dilo: la corrección de un evento publicado se cierra solo con un cambio real.

## Al terminar

Di cuál era la causa, cómo la comprobaste, qué cambiaste y si pasó la prueba, con lo que se vio salir. Si la respuesta de la prueba fue simulada, también la de `gtm_validate_catalog_events`, dilo. El sitio sigue fallando hasta que se publique con `/gtm-tracking:publish`: no publiques ni reviertas por otro medio.

Si la prueba no se pudo comprobar, da los pasos de la vista previa (`blocked.md`).
