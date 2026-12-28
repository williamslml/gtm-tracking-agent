---
name: manage
description: Crea, edita, pausa, reactiva o borra tags, triggers y variables de Google Tag Manager a partir de una descripción en palabras. Encuentra el elemento, elige evento, datos y alcance, arma los tags y los prueba. Úsala para medir clics, formularios, compras o páginas, para enviar un evento a otra plataforma, para cambiar uno que funciona o para dejar de medir algo.
argument-hint: "[qué quieres medir, cambiar o quitar]"
allowed-tools: Read(${CLAUDE_PLUGIN_ROOT}/skills/**), mcp__plugin_gtm-tracking_gtm__gtm_list_properties, mcp__plugin_gtm-tracking_gtm__gtm_get_client_context, mcp__plugin_gtm-tracking_gtm__gtm_record_client_note, mcp__plugin_gtm-tracking_gtm__gtm_list_sdk_updates, mcp__plugin_gtm-tracking_gtm__gtm_get_container_roles, mcp__plugin_gtm-tracking_gtm__gtm_detect_tagging_style, mcp__plugin_gtm-tracking_gtm__gtm_get_tag_placement_policy, mcp__plugin_gtm-tracking_gtm__gtm_get_or_create_active_workspace, mcp__plugin_gtm-tracking_gtm__gtm_create_isolated_workspace, mcp__plugin_gtm-tracking_gtm__gtm_get_workspace_status, mcp__plugin_gtm-tracking_gtm__gtm_sync_workspace, mcp__plugin_gtm-tracking_gtm__gtm_resolve_conflict, mcp__plugin_gtm-tracking_gtm__gtm_list_workspace_elements, mcp__plugin_gtm-tracking_gtm__gtm_find_entity_by_name, mcp__plugin_gtm-tracking_gtm__gtm_scan_existing_container, mcp__plugin_gtm-tracking_gtm__gtm_check_impact, mcp__plugin_gtm-tracking_gtm__gtm_get_knowledge, mcp__plugin_gtm-tracking_gtm__gtm_save_knowledge_event, mcp__plugin_gtm-tracking_gtm__gtm_list_event_contracts, mcp__plugin_gtm-tracking_gtm__gtm_record_event_contract, mcp__plugin_gtm-tracking_gtm__gtm_get_platform_status, mcp__plugin_gtm-tracking_gtm__gtm_list_platform_connections, mcp__plugin_gtm-tracking_gtm__gtm_suggest_platforms, mcp__plugin_gtm-tracking_gtm__gtm_connect_platform, mcp__plugin_gtm-tracking_gtm__gtm_list_templates, mcp__plugin_gtm-tracking_gtm__gtm_get_template, mcp__plugin_gtm-tracking_gtm__gtm_ensure_template_installed, mcp__plugin_gtm-tracking_gtm__gtm_enable_built_in_variables, mcp__plugin_gtm-tracking_gtm__gtm_create_variable, mcp__plugin_gtm-tracking_gtm__gtm_create_trigger, mcp__plugin_gtm-tracking_gtm__gtm_create_tag, mcp__plugin_gtm-tracking_gtm__gtm_update_tag, mcp__plugin_gtm-tracking_gtm__gtm_update_trigger, mcp__plugin_gtm-tracking_gtm__gtm_pause_tag, mcp__plugin_gtm-tracking_gtm__gtm_unpause_tag, mcp__plugin_gtm-tracking_gtm__gtm_delete_elements, mcp__plugin_gtm-tracking_gtm__gtm_validate_custom_html, mcp__plugin_gtm-tracking_gtm__gtm_get_sdk_status, mcp__plugin_gtm-tracking_gtm__gtm_update_tracking_sdk, mcp__plugin_gtm-tracking_gtm__gtm_check_tracking_sdk, mcp__plugin_gtm-tracking_gtm__gtm_register_pending_item, mcp__plugin_gtm-tracking_gtm__gtm_list_pending_items, mcp__plugin_gtm-tracking_gtm__gtm_get_pending_item, mcp__plugin_gtm-tracking_gtm__gtm_run_qa, mcp__plugin_gtm-tracking_gtm__gtm_quick_preview_check, mcp__plugin_gtm-tracking_gtm__browser_find_element, mcp__plugin_gtm-tracking_gtm__browser_observe_page, mcp__plugin_gtm-tracking_gtm__browser_preview_event_config, mcp__plugin_gtm-tracking_gtm__browser_screenshot, mcp__plugin_gtm-tracking_gtm__browser_get_datalayer, mcp__plugin_gtm-tracking_gtm__browser_get_network_calls
---

# Crear, cambiar, pausar o borrar

Si todavía no está en la conversación, carga la skill `gtm-tracking:tracking`: trae las reglas comunes. De sus referencias, lee `scope.md`, `signals.md` y `events.md`, y según el estilo `event-config.md` o `native.md`.

Pedido de la persona: $ARGUMENTS

Sin pedido, pregunta qué quiere medir, cambiar o quitar y en qué página, con un ejemplo corto. Si algo que ya existe está fallando, sigue con `/gtm-tracking:fix`.

## Medir algo nuevo

1. **Contexto.** Llama a `gtm_list_properties` y elige la propiedad por el sitio. Comprueba sus roles, su alcance y sus estilos. Lee lo que ya se sabe del cliente con `gtm_get_client_context` y mira si hay una versión nueva del SDK con `gtm_list_sdk_updates`. Si falta la conexión o la propiedad, sigue con `/gtm-tracking:setup`.
2. **Lo que existe.** Pide el workspace con `gtm_get_or_create_active_workspace`. Busca con `gtm_list_workspace_elements` y `gtm_get_knowledge` si algo ya mide esa acción. Si existe, amplíalo en vez de crear otro.
3. **Señal, elemento y alcance.** Decide qué prueba que la acción ocurrió. Usa `browser_find_element` para el elemento y `browser_observe_page` para ver qué guarda el sitio, qué pide a su servidor y qué cambia al repetir la acción. Si la persona quiere medir un resultado, no uses el clic del intento. Si el pedido tiene condiciones, varios momentos, un plazo o algo que limpiar, ármalo con los bloques de `signals.md`. Si un clic alcanza, no agregues nada más. Define páginas y excepciones.
4. **Evento y datos.** Elige el nombre, los parámetros y sus fuentes, con el orden de `events.md`: lo que pidió, las convenciones del cliente, Knowledge y la convención por defecto.
5. **Alcance y plataformas.** Define qué se va a medir, dónde, con qué datos y a qué plataformas llega, sin esperar un visto bueno. Si no dijo a cuáles, usa GA4 cuando esté conectado y dilo al final. Pregunta antes de escribir solo si lo que falta cambia lo que vas a crear. Si solo falta acordar la prueba, porque enviaría un formulario, registraría una cuenta o compraría, no frena lo demás: crea y registra, y pide al final, en un solo mensaje, lo que necesitas para probar.
6. **Construcción.** Sigue el recorrido del estilo elegido: `sdk` o `native`.
7. **Plataformas.** Crea o reutiliza el tag que envía el evento.
8. **Registro.** Anota cada tag nuevo o cambiado con `gtm_register_pending_item`.
9. **Prueba.** Corre `gtm_run_qa`. Si falla, corrige según el motivo y repite.

Si hay dos interpretaciones que dan resultados distintos, pregunta cuál es antes de escribir.

## Cambiar algo

Lo que creó otra persona no se edita, pausa ni borra directamente. Si pidió cambiarlo, dile que quedará a cargo del plugin y pasará por su QA, e incorpóralo con `gtm_adopt_entity`.

Toca solo lo que cambió en el pedido. Comprueba antes qué se afecta con `gtm_check_impact`: el tag, su trigger y sus variables, si los vas a cambiar. Conserva los parámetros, las condiciones y las excepciones que ya estaban. Si el cambio deja sin medir algo que la persona no pidió, pregunta antes; si no, hazlo, actualiza su registro y vuelve a probar. Al final di cómo estaba, cómo quedó y qué más cambió. Un cambio de nombre de un evento o de un parámetro que otros escuchan, o que se vigila, se pregunta antes.

## Pausar, reactivar o borrar

1. Encuentra cada tag con `gtm_find_entity_by_name` o `gtm_list_workspace_elements`. Si hay varios parecidos y no se deduce cuál, pregunta.
2. Mira qué se afecta con `gtm_check_impact`.
3. Si pidió dejar de medir, pausa con `gtm_pause_tag`, que se puede deshacer con `gtm_unpause_tag`. Pregunta antes solo si la pausa apaga además algo que no pidió, como los eventos que dependen de un tag base.
4. Si pidió borrar, di en una o dos líneas qué deja de medirse y si está publicado, y llama a `gtm_delete_elements` una sola vez, con todo: los tags pedidos y los triggers y variables que creó el plugin para ellos y ya nadie usa. Deja lo compartido y lo que ya existía. El diálogo es la confirmación; si lo cancela, no insistas.
5. El sitio no cambia hasta que se publique. Si estaba publicado, sigue con `/gtm-tracking:publish`: su diálogo lista lo que deja de medir.

Un tag reactivado pasa por la prueba si cambió o si nunca la pasó.

## Al terminar

Di qué se mide, dónde, a qué plataformas llega y si pasó la prueba. Si mides un resultado, di en una frase por qué esa señal prueba que ocurrió. Aclara lo que no se pudo comprobar. Lo creado no está en el sitio hasta que se publique con `/gtm-tracking:publish`: no publiques ni reviertas por otro medio.

Sugiere un solo paso. Si pasó, `/gtm-tracking:publish`. Si el sitio bloqueó la prueba, los pasos de la vista previa.
