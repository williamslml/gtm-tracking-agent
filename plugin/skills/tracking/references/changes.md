# Cambiar, pausar, borrar o deshacer

Requerimiento, registro y prueba siguen igual que al medir algo nuevo.

## Qué se afecta

Antes de editar, pausar o borrar algo que ya existe, llama a `gtm_check_impact` con cada elemento que vas a tocar.

- Si no afecta a nadie más, dilo y sigue. **Si afecta a otros,** di en **Riesgos** cuántos eventos y cuáles, primero los publicados y los que se vigilan (`watchedEvents`), y si otra propiedad los usa (`otherProperties`). Di también lo que no se pudo revisar (`notReviewed`) si importa.
- **Al editar algo compartido** para un solo evento, no lo toques: crea un trigger o una variable para ese evento. Si el cambio es para todos, dilo y vuelve a probar los `affectedTags`.
- **Al cambiar el nombre de un evento o de un parámetro,** lo que lo escucha deja de funcionar. Cambia las dos partes o ninguna, y avisa que en GA4 el nombre nuevo empieza de cero.
- **Al pausar,** lo que depende de ese tag también se queda sin datos. Si apaga además algo que no pidió, pregunta antes.
- **Al borrar,** usa `gtm_delete_elements` una sola vez, con toda la lista: tags, triggers y variables. El servidor los borra en orden y devuelve lo que quedó fuera. Admite 50 por llamada: si son más, parte en lotes, cada uno con su diálogo. Si otros elementos del mismo pedido lo usan, pásalos en `deletingWith`. Si `canDelete` es `false`, explica qué lo necesita y propón cómo resolverlo, sin quitar nada que la persona no haya pedido.

## Cambiar algo

Lo que creó otra persona no se edita, pausa ni borra directamente. Si pidió cambiarlo, dile que quedará a cargo del plugin y pasará por su QA, e incorpóralo con `gtm_adopt_entity`.

Toca solo lo que cambió en el pedido, mirando antes qué se afecta: el tag, su trigger y sus variables, si los vas a cambiar. Un tag se edita con `gtm_update_tag` y un trigger con `gtm_update_trigger`. Conserva los parámetros, las condiciones y las excepciones que ya estaban. Si el cambio deja sin medir algo que la persona no pidió, pregunta antes; si no, hazlo, actualiza su registro y vuelve a probar. Al final di cómo estaba, cómo quedó y qué más cambió. Un cambio de nombre de un evento o de un parámetro que otros escuchan, o que se vigila, se pregunta antes.

Una variable se edita con `gtm_update_variable`: antes avisa en una línea qué más la usa. Si al cambiarla afectaría a algo que no se pidió, crea otra con `gtm_create_variable`, apunta a ella los tags y triggers del pedido y conserva la anterior; si la creó el plugin y ya nadie la usa, dilo y bórrala solo si la persona lo pidió. Renombrar una variable que está en uso no se admite.

Si la persona pide ordenar en carpetas, usa `gtm_organize_folder`.

## Pausar, reactivar o borrar

1. Encuentra cada tag con `gtm_find_entity_by_name` o `gtm_list_workspace_elements`. Si hay varios parecidos y no se deduce cuál, pregunta.
2. Mira qué se afecta.
3. Si pidió dejar de medir, pausa con `gtm_pause_tag`, que se puede deshacer con `gtm_unpause_tag`. Pregunta antes solo si la pausa apaga además algo que no pidió, como los eventos que dependen de un tag base.
4. Si pidió borrar, di en una o dos líneas qué deja de medirse y si está publicado, y llama a `gtm_delete_elements` una sola vez, con todo: los tags pedidos y los triggers y variables que creó el plugin para ellos y ya nadie usa. Deja lo compartido y lo que ya existía. El diálogo es la confirmación.
5. El sitio no cambia hasta que se publique.

Un tag reactivado pasa por la prueba si cambió o si nunca la pasó.

## Deshacer un requerimiento

Cuando un pedido puede referirse a algo publicado y a algo sin publicar, como «deshaz lo último», y hay de los dos, pregunta cuál en una sola pregunta, con lo que cambia cada opción, antes de borrar, pausar o publicar nada: que uno sea más reciente o se pueda recomendar no la contesta.

1. Encuéntralo con `gtm_get_requirement`, sin `requirementId`; si varios pueden ser, pregunta cuál. Con su `requirementId` trae qué creó, qué cambió y cómo revertirlo.
2. Mira qué más usa cada elemento. Lo que otros necesitan se queda.
3. Lo que creó se borra en una sola llamada a `gtm_delete_elements`, o se pausa si la persona solo quiere dejar de medir. Lo que cambió vuelve a como estaba. Sin publicar, `gtm_discard_changes` deja tags, triggers y variables como están publicados (hasta 50, con un diálogo; lo nuevo que nunca se publicó no entra y se borra). Si el elemento lleva además cambios de otro pedido, repón solo el valor anterior, que sale de `gtm_review_changes`. Lo publicado toma su valor de `gtm_explain_rollback` con la versión anterior, y se prueba de nuevo. Si no puedes leerlo, dilo y no lo reconstruyas de memoria.
4. Si ya estaba publicado, el sitio cambia al publicar. Volver a la versión anterior, con `/gtm-tracking:rollback`, deshace además todo lo publicado después: dilo antes de ofrecerlo.
