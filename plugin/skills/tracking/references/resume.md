# Si algo se corta

- Registra cada tag con `gtm_register_pending_item` en cuanto lo termines: eso es el avance guardado.
- Con la cuota agotada (`QUOTA_EXCEEDED`), la herramienta ya esperó y reintentó: no insistas. Sigue con lo que no use esa conexión y di qué quedó hecho, qué falta y que puede pedirte seguir más tarde.
- Antes de repetir una escritura que falló o quedó sin confirmar, mira si llegó a hacerse. Al retomar, lee lo que hay con `gtm_list_pending_items` y `gtm_review_changes`, sigue desde ahí sin crear nada dos veces y di primero qué quedó hecho y qué falta.
