# Cambiar, pausar, borrar o deshacer

## Qué se afecta

Antes de editar, pausar o borrar algo que ya existe, llama a `gtm_check_impact` con cada elemento que vas a tocar.

- Si no afecta a nadie más, dilo y sigue. **Si afecta a otros,** di en **Riesgos** cuántos eventos y cuáles, primero los publicados y los que se vigilan (`watchedEvents`), y si otra propiedad los usa (`otherProperties`). Di también lo que no se pudo revisar (`notReviewed`) si importa.
- **Al editar algo compartido** para un solo evento, no lo toques: crea un trigger o una variable para ese evento. Si el cambio es para todos, dilo y vuelve a probar los `affectedTags`.
- **Al cambiar el nombre de un evento o de un parámetro,** lo que lo escucha deja de funcionar. Cambia las dos partes o ninguna, y avisa que en GA4 el nombre nuevo empieza de cero.
- **Al pausar,** lo que depende de ese tag también se queda sin datos. Si apaga además algo que no pidió, pregunta antes.
- **Al borrar,** usa `gtm_delete_elements` una sola vez, con toda la lista: tags, triggers y variables. El servidor los borra en orden y devuelve lo que quedó fuera. Si otros elementos del mismo pedido lo usan, pásalos en `deletingWith`. Si `canDelete` es `false`, explica qué lo necesita y propón cómo resolverlo, sin quitar nada que la persona no haya pedido.

## Cambiar algo

Lo que creó otra persona no se edita, pausa ni borra directamente. Si pidió cambiarlo, dile que quedará a cargo del plugin y pasará por su QA, e incorpóralo con `gtm_adopt_entity`.

Toca solo lo que cambió en el pedido. Comprueba antes qué se afecta con `gtm_check_impact`: el tag, su trigger y sus variables, si los vas a cambiar. Conserva los parámetros, las condiciones y las excepciones que ya estaban. Si el cambio deja sin medir algo que la persona no pidió, pregunta antes; si no, hazlo, actualiza su registro y vuelve a probar. Al final di cómo estaba, cómo quedó y qué más cambió. Un cambio de nombre de un evento o de un parámetro que otros escuchan, o que se vigila, se pregunta antes.

Una variable no se edita: crea otra con `gtm_create_variable` y apunta a ella los tags y triggers del pedido. Conserva la anterior si algo más la usa; si la creó el plugin y ya nadie la usa, dilo y bórrala solo si la persona lo pidió.

## Pausar, reactivar o borrar

1. Encuentra cada tag con `gtm_find_entity_by_name` o `gtm_list_workspace_elements`. Si hay varios parecidos y no se deduce cuál, pregunta.
2. Mira qué se afecta con `gtm_check_impact`.
3. Si pidió dejar de medir, pausa con `gtm_pause_tag`, que se puede deshacer con `gtm_unpause_tag`. Pregunta antes solo si la pausa apaga además algo que no pidió, como los eventos que dependen de un tag base.
4. Si pidió borrar, di en una o dos líneas qué deja de medirse y si está publicado, y llama a `gtm_delete_elements` una sola vez, con todo: los tags pedidos y los triggers y variables que creó el plugin para ellos y ya nadie usa. Deja lo compartido y lo que ya existía. El diálogo es la confirmación; si lo cancela, no insistas.
5. El sitio no cambia hasta que se publique.

Un tag reactivado pasa por la prueba si cambió o si nunca la pasó.

## Deshacer un requerimiento

«Deshaz lo último» no dice si es algo publicado o algo que sigue sin publicar. Si hay de los dos, pregunta cuál en una sola pregunta, con lo que cambia cada opción, antes de borrar, pausar o publicar nada: que sea lo más reciente o que se pueda recomendar no la contesta.

1. Encuéntralo con `gtm_get_requirement`, sin `requirementId`; si varios pueden ser, pregunta cuál. Con su `requirementId` trae qué creó, qué cambió y cómo revertirlo.
2. Mira con `gtm_check_impact` qué más usa cada elemento. Lo que otros necesitan se queda.
3. Lo que creó se borra en una sola llamada a `gtm_delete_elements`, o se pausa si la persona solo quiere dejar de medir. Lo que cambió vuelve a como estaba: el valor anterior sale de `gtm_review_changes` si no se publicó, o de `gtm_explain_rollback` con la versión anterior, y se prueba de nuevo. Si no puedes leerlo, dilo y no lo reconstruyas de memoria.
4. Si ya estaba publicado, el sitio cambia al publicar. Volver a la versión anterior, con `/gtm-tracking:rollback`, deshace además todo lo publicado después: dilo antes de ofrecerlo.
