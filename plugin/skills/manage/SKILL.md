---
name: manage
description: Crea, edita, pausa, reactiva o borra tags, triggers y variables de Google Tag Manager a partir de una descripción en palabras o de un archivo de implementación (Excel, Word, PDF, Google Sheets, CSV o imágenes). Encuentra el elemento, elige evento, datos y alcance, arma los tags y los prueba. Úsala para medir clics, formularios, compras o páginas, para descubrir qué medir en un sitio, una sección o unas rutas y etiquetarlo, para deshacer un requerimiento, para enviar un evento a otra plataforma, para implementar los eventos de un archivo que le enviaron, para cambiar uno que funciona, para dejar de medir algo, para instalar, actualizar o migrar el SDK o para conectar una plataforma.
argument-hint: "[qué quieres medir, cambiar o quitar, o la ruta de un archivo]"
allowed-tools: Read(${CLAUDE_PLUGIN_ROOT}/skills/**), mcp__plugin_gtm-tracking_gtm__gtm_list_properties, mcp__plugin_gtm-tracking_gtm__gtm_get_client_context, mcp__plugin_gtm-tracking_gtm__gtm_record_client_note, mcp__plugin_gtm-tracking_gtm__gtm_list_sdk_updates, mcp__plugin_gtm-tracking_gtm__gtm_get_container_roles, mcp__plugin_gtm-tracking_gtm__gtm_detect_tagging_style, mcp__plugin_gtm-tracking_gtm__gtm_get_or_create_active_workspace, mcp__plugin_gtm-tracking_gtm__gtm_create_isolated_workspace, mcp__plugin_gtm-tracking_gtm__gtm_get_workspace_status, mcp__plugin_gtm-tracking_gtm__gtm_sync_workspace, mcp__plugin_gtm-tracking_gtm__gtm_list_workspace_elements, mcp__plugin_gtm-tracking_gtm__gtm_find_entity_by_name, mcp__plugin_gtm-tracking_gtm__gtm_scan_existing_container, mcp__plugin_gtm-tracking_gtm__gtm_check_impact, mcp__plugin_gtm-tracking_gtm__gtm_get_knowledge, mcp__plugin_gtm-tracking_gtm__gtm_save_knowledge_event, mcp__plugin_gtm-tracking_gtm__gtm_list_event_contracts, mcp__plugin_gtm-tracking_gtm__gtm_record_event_contract, mcp__plugin_gtm-tracking_gtm__gtm_get_platform_status, mcp__plugin_gtm-tracking_gtm__gtm_list_platform_connections, mcp__plugin_gtm-tracking_gtm__gtm_suggest_platforms, mcp__plugin_gtm-tracking_gtm__gtm_connect_platform, mcp__plugin_gtm-tracking_gtm__gtm_list_templates, mcp__plugin_gtm-tracking_gtm__gtm_get_template, mcp__plugin_gtm-tracking_gtm__gtm_ensure_template_installed, mcp__plugin_gtm-tracking_gtm__gtm_enable_built_in_variables, mcp__plugin_gtm-tracking_gtm__gtm_create_variable, mcp__plugin_gtm-tracking_gtm__gtm_create_trigger, mcp__plugin_gtm-tracking_gtm__gtm_create_tag, mcp__plugin_gtm-tracking_gtm__gtm_update_tag, mcp__plugin_gtm-tracking_gtm__gtm_update_trigger, mcp__plugin_gtm-tracking_gtm__gtm_update_variable, mcp__plugin_gtm-tracking_gtm__gtm_discard_changes, mcp__plugin_gtm-tracking_gtm__gtm_organize_folder, mcp__plugin_gtm-tracking_gtm__gtm_pause_tag, mcp__plugin_gtm-tracking_gtm__gtm_unpause_tag, mcp__plugin_gtm-tracking_gtm__gtm_delete_elements, mcp__plugin_gtm-tracking_gtm__gtm_validate_custom_html, mcp__plugin_gtm-tracking_gtm__gtm_get_sdk_status, mcp__plugin_gtm-tracking_gtm__gtm_update_tracking_sdk, mcp__plugin_gtm-tracking_gtm__gtm_check_tracking_sdk, mcp__plugin_gtm-tracking_gtm__gtm_register_pending_item, mcp__plugin_gtm-tracking_gtm__gtm_list_pending_items, mcp__plugin_gtm-tracking_gtm__gtm_get_pending_item, mcp__plugin_gtm-tracking_gtm__gtm_run_qa, mcp__plugin_gtm-tracking_gtm__gtm_quick_preview_check, mcp__plugin_gtm-tracking_gtm__browser_find_element, mcp__plugin_gtm-tracking_gtm__browser_observe_page, mcp__plugin_gtm-tracking_gtm__browser_preview_event_config, mcp__plugin_gtm-tracking_gtm__browser_screenshot, mcp__plugin_gtm-tracking_gtm__browser_get_datalayer, mcp__plugin_gtm-tracking_gtm__browser_get_network_calls, mcp__plugin_gtm-tracking_gtm__gtm_review_changes, mcp__plugin_gtm-tracking_gtm__gtm_save_implementation_report, mcp__plugin_gtm-tracking_gtm__gtm_ensure_tracking_sdk_installed, mcp__plugin_gtm-tracking_gtm__gtm_migrate_tracking_sdk, mcp__plugin_gtm-tracking_gtm__gtm_update_platform_connection, mcp__plugin_gtm-tracking_gtm__browser_inventory_routes, mcp__plugin_gtm-tracking_gtm__gtm_query_catalog, mcp__plugin_gtm-tracking_gtm__gtm_open_requirement, mcp__plugin_gtm-tracking_gtm__gtm_get_requirement, mcp__plugin_gtm-tracking_gtm__gtm_explain_rollback, mcp__plugin_gtm-tracking_gtm__gtm_validate_catalog_events, mcp__plugin_gtm-tracking_gtm__gtm_approve_blocked_qa
---

# Crear, cambiar, pausar o borrar

Si todavía no está en la conversación, carga la skill `gtm-tracking:tracking`: trae las reglas comunes. De sus referencias, lee solo las que pide el trabajo:

| Trabajo | Referencias |
| --- | --- |
| Pausar, reactivar o borrar | `changes.md` |
| Medir algo nuevo | `standard.md`, `scope.md`, `events.md` y `testing.md`; según el estilo, `event-config.md` o `native.md`. Solo si un clic no alcanza, `signals.md`, y con el SDK, `event-logic.md` |
| Medir un sitio, una sección, un recorrido o unas rutas sin decir qué acciones | `routes.md` y las de «Medir algo nuevo» |
| Implementar un archivo que mandaron | `files.md` y las de «Medir algo nuevo» |
| Cambiar algo o deshacer un requerimiento | `changes.md`, `standard.md`, `testing.md` y la del dato que cambia |
| Conectar una plataforma o enviarle un evento | `platforms.md` |
| Instalar, actualizar o migrar el SDK, o un evento entre dos propiedades | `containers.md` |
| Escribir un script o una variable de JavaScript | `code.md` |

Pedido de la persona: $ARGUMENTS

Sin pedido, pregunta qué quiere medir, cambiar o quitar y en qué página, con un ejemplo corto. Si algo que ya existe está fallando, sigue con `/gtm-tracking:fix`.

## Medir por rutas

Cuando pide medir un sitio, una sección, un recorrido o unas rutas sin decir qué acciones. Si ya nombró lo que quiere medir («mide el botón Cotizar») o mandó un archivo, no preguntes por rutas ni propongas: hazlo.

- Si el pedido no dice ni rutas ni qué medir («mide mi sitio»), pregunta una sola vez, antes de recorrer: «¿En qué rutas lo mido? Pásame las que te interesan, por ejemplo /planes y /contacto, o responde «descubre tú»».
- Si se deduce del pedido («mide /planes», «mide el proceso de compra», «descubre tú las rutas»), no preguntes: sigue `routes.md`.
- Con «hazlo sin proponerme nada», se salta la propuesta de `routes.md`: crea y prueba lo recomendado.

## Medir algo nuevo

1. **Contexto.** Llama a `gtm_list_properties` y elige la propiedad por el sitio. Comprueba sus roles, su alcance y sus estilos. Lee lo que ya se sabe del cliente con `gtm_get_client_context`, con el mapa y el código por partes si vas a enviar o escribir algo, y mira si hay una versión nueva del SDK con `gtm_list_sdk_updates`.
2. **Lo que existe.** Pide el workspace con `gtm_get_or_create_active_workspace`. Busca con `gtm_list_workspace_elements` y `gtm_get_knowledge` si algo ya mide esa acción. Si existe, amplíalo en vez de crear otro, y decide si es el mismo envío (`events.md`).
3. **Señal, elemento y alcance.** Decide qué prueba que la acción ocurrió. Usa `browser_find_element` para el elemento y `browser_observe_page` para ver qué guarda el sitio, qué pide a su servidor y qué cambia al repetir la acción. Si la persona quiere medir un resultado, no uses el clic del intento. Si el resultado depende de un formulario, `browser_inventory_routes` dice a dónde lo envía: cubre ese pedido con `simulate` y mira su éxito y su error antes de preguntar. Si el pedido tiene condiciones, varios momentos, un plazo o algo que limpiar, ármalo con los bloques de `signals.md`. Si un clic alcanza, no agregues nada más. Define páginas y excepciones.
4. **Evento y datos.** Elige el nombre, los parámetros y sus fuentes, con el orden de `events.md`: lo que pidió, las convenciones del cliente, Knowledge y la convención por defecto.
5. **Alcance y plataformas.** Define qué se va a medir, dónde, con qué datos y a qué plataformas llega, sin esperar un visto bueno. Si no dijo a cuáles, usa GA4 cuando esté conectado y dilo al final. Las preguntas van como dice «Cuándo preguntar», en un solo mensaje: antes de escribir, solo si lo que falta cambia lo que vas a crear, y entonces ese mensaje lleva también los datos de las pruebas con efectos. Si la prueba es lo único que falta, no frena: crea, registra, prueba lo demás y pídela al final.
6. **Construcción.** Abre el requerimiento con `gtm_open_requirement`, o retoma el que siga sin publicar. Sigue el recorrido del estilo elegido: `sdk` o `native`. Si la medición necesita el SDK y el sitio no lo carga, sigue «SDK» de `containers.md`.
7. **Plataformas.** Crea o reutiliza el tag que envía el evento.
8. **Registro.** Anota cada tag nuevo o cambiado con `gtm_register_pending_item`, con su requerimiento.
9. **Prueba.** Corre `gtm_run_qa` como dice «Antes de escribir» de la skill común. Si no queda ninguna, no la corras. Si falla, corrige según el motivo y repite con las que fallaron.

Si hay dos interpretaciones que dan resultados distintos, pregunta cuál es antes de escribir.

Si solo pide el SDK, sigue «SDK» de `containers.md`; si solo pide conectar plataformas, `platforms.md`.

Si lo único que falta es qué SDK usa, pregunta solo eso, con la opción recomendada: sin proponer eventos ni pedir pruebas en el mismo mensaje.

## Cambiar, pausar, borrar o deshacer

Sigue `changes.md`. Lo que existe se edita con `gtm_update_tag`, `gtm_update_trigger` o `gtm_update_variable`. «Deshazlo en el workspace», o dejar algo como está publicado, se hace con `gtm_discard_changes`.

## Requerimiento y evidencia

Cada pedido que crea o cambia eventos queda como requerimiento del cliente. Vale también para un archivo y para un cambio.

- Ábrelo con `gtm_open_requirement` antes de crear o cambiar, sin preguntar: la descripción, de tres a cinco palabras, sale del pedido. El ticket y quién lo pidió, solo si los dijo.
- Si el pedido continúa uno sin publicar, retómalo con su `requirementId`; `gtm_get_requirement` los lista. No crees dos para el mismo trabajo.
- Pasa el `requirementId` al registrar cada tag y, en `parameterValues`, los valores posibles de cada dato: `all` si viste todos, `examples` si son algunos y `unconfirmed` si no se sabe. Sin datos personales.
- `gtm_run_qa` deja la evidencia de cada prueba y actualiza el requerimiento y el catálogo. Di sus avisos, como una captura que puede mostrar datos personales.

## Al terminar

Di qué se mide, dónde, a qué plataformas llega y si pasó la prueba. Si mides un resultado, di en una frase por qué esa señal prueba que ocurrió. Si hubo un script, di qué reutilizaste y qué agregaste. Aclara lo que no se pudo comprobar. Lo creado no está en el sitio hasta que se publique con `/gtm-tracking:publish`: no publiques ni reviertas por otro medio.

Si la prueba no se pudo comprobar, da los pasos de la vista previa (`blocked.md`).
