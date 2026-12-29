---
name: audit
description: Revisa un contenedor de Google Tag Manager y explica qué está mal, qué riesgo tiene y cómo corregirlo, separando lo publicado de los cambios sin publicar. No cambia nada. Úsala para auditar, buscar duplicados, tags rotos o datos personales, o antes de tomar un contenedor ajeno.
argument-hint: "[propiedad]"
allowed-tools: Read(${CLAUDE_PLUGIN_ROOT}/skills/**), mcp__plugin_gtm-tracking_gtm__gtm_list_properties, mcp__plugin_gtm-tracking_gtm__gtm_audit_container, mcp__plugin_gtm-tracking_gtm__gtm_scan_existing_container, mcp__plugin_gtm-tracking_gtm__gtm_get_container_roles, mcp__plugin_gtm-tracking_gtm__gtm_get_client_context, mcp__plugin_gtm-tracking_gtm__gtm_check_impact, mcp__plugin_gtm-tracking_gtm__gtm_list_workspace_elements, mcp__plugin_gtm-tracking_gtm__gtm_list_pending_items, mcp__plugin_gtm-tracking_gtm__gtm_review_changes
---

# Auditar

Si todavía no está en la conversación, carga la skill `gtm-tracking:tracking`: trae las reglas comunes. Lee sus referencias `health.md` y `standard.md` antes de responder: con la segunda juzga qué le falta o le sobra a un evento.

Pedido de la persona: $ARGUMENTS

1. Elige la propiedad. Con una sola, usa esa. Con varias, la que se deduzca del pedido; si no se puede saber, pregunta cuál.
2. Elige el alcance sin preguntar: `scope: all`. Usa `monitored`, que revisa los de `monitoring.md`, solo si pide sus eventos importantes o los que vigila. Si ahí no hay eventos elegidos, audita todo y dilo en una línea.
3. Llama a `gtm_audit_container`. También abre el sitio para comparar lo que carga. Usa `checkSite: false` solo si la persona no quiere que se visite.
4. Si hay más hallazgos que los de la primera página, sigue con `offset` hasta tenerlos todos antes de resumir.
5. Responde en este orden:
   - una frase con el alcance, el estado general y cuántos hallazgos altos hay;
   - los más importantes, con qué pasa, a quién afecta y cómo se corrige;
   - lo que agregan o resuelven los cambios sin publicar;
   - lo que no se revisó, y por qué.
6. Si pide el informe, usa `saveReport` y di dónde quedó. Es un archivo `.md`.

Los nombres de eventos se comparan con las convenciones del cliente, Knowledge y la convención por defecto. Si el cliente tiene su propio estilo y todavía no se guardó, sugiere `/gtm-tracking:client-context` antes de leer esos hallazgos como errores. Si ya se aprendió, `gtm_get_client_context` con `part` dice cómo arma su código (`code`) y qué alimenta cada plataforma (`map`): úsalo para decir a quién afecta un hallazgo, no para darlo por bueno.

La auditoría no cambia nada. No corrijas sin que la persona lo pida, y no publiques ni reviertas por otro medio que `/gtm-tracking:publish`.
