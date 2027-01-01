# Estilo nativo de GTM

El tag de la plataforma se activa directo con un trigger de GTM. Aquí no aplica nada del SDK: ni `window.tracker`, ni su configuración, ni `browser_preview_event_config`, ni las variables `DataLayer - <parámetro>`, ni los tags globales de GA4. Lo demás sigue igual: intención, alcance, reutilizar, nombres, plataformas y QA.

## Recorrido

1. **Elemento.** Búscalo con `browser_find_element` y usa su selector. Mira [scope.md](scope.md).
2. **Trigger.** Busca uno equivalente con `gtm_find_entity_by_name` o `gtm_list_workspace_elements`. Si existe, reutilízalo. Si no, créalo con `gtm_create_trigger`. No cambies uno que usan otros tags sin revisar a cuáles afecta.
3. **Variables integradas.** Las que usan las condiciones del trigger se habilitan solas. Si el tag lee otra, como `{{Click Text}}`, llama antes a `gtm_enable_built_in_variables`.
4. **Tag.** Uno por evento y plataforma, activado por ese trigger. En GA4 es `gaawe`, con `eventName` según [events.md](events.md): manda el estilo del cliente y, sin él, snake_case. Nunca Custom HTML.
5. **QA.** Regístralo con `taggingStyle: 'native'` y la prueba por red. Mira [testing.md](testing.md).

## Qué trigger usar

| Acción | `type` | Detalle |
| --- | --- | --- |
| Clic en un botón u otro elemento | `click` | Condición `cssSelector` sobre `{{Click Element}}` |
| Clic en un enlace que navega | `linkClick` | Agrega `waitForTags` y `checkValidation` |
| Envío de un formulario | `formSubmission` | Condición sobre `{{Form ID}}`, `{{Form Classes}}` o `{{Form Element}}`. Con `checkValidation` no cuenta los envíos inválidos |
| Algo aparece en pantalla | `elementVisibility` | Sirve para mensajes de éxito, con `observeDomChanges` |
| Desplazamiento | `scrollDepth` | Porcentajes de la página |
| Cambio de página sin recarga | `historyChange` |  |
| Tiempo en la página | `timer` |  |
| Vista de una página | `PAGEVIEW`, `DOMREADY` o `WINDOWLOADED` | Condición sobre `{{Page Path}}` o `{{Page URL}}` |
| Un evento que el sitio ya envía | `CUSTOM_EVENT` | El nombre exacto, comprobado antes con `browser_observe_page` |

Los campos exactos están en [generated/triggers.md](generated/triggers.md).

- El clic suele caer en un hijo del botón, como su icono. Cubre los dos: `.cta, .cta *`.
- Un formulario que se envía sin recargar puede no activar `formSubmission`. Mide el mensaje de éxito con `elementVisibility`.
- El alcance y las excepciones van como condiciones del trigger.

## Con el SDK propio del sitio

Si el sitio tiene su propio SDK y envía eventos a la capa de datos, aprovéchalos en vez de medir lo mismo otra vez. `/gtm-tracking:client-context` deja anotados esos eventos y sus parámetros.

1. Haz la acción con `browser_observe_page` e `interactions` y comprueba el nombre exacto del evento en `dataLayerEvents`. Los datos de un evento que sale al cargar se ven con `browser_get_datalayer`, con el `sessionId` que da `browser_find_element` en esa página. Los de uno que sale con una acción no se ven ahí: pide a la persona un ejemplo de lo que envía.
2. Crea un trigger `CUSTOM_EVENT` con ese nombre y una variable de capa de datos por cada dato que necesites.
3. Activa con él el tag de la plataforma. En el QA, `expectedEvent` lleva ese nombre.

Si su SDK no envía ese evento, ofrece dos caminos: describirle el evento para que lo agregue quien mantiene su código, o medirlo con un trigger nativo.

## De dónde salen los datos

1. Una variable integrada, como `{{Click Text}}` o `{{Page Path}}`.
2. Una variable de elemento del DOM (`d`) o de evento automático (`aev`), creada con `gtm_create_variable` si no existe.
3. Una variable de capa de datos (`v`) si el sitio ya envía el dato por su cuenta.

En nativo no hay variables de JavaScript ni HTML propio. El código de [code.md](code.md) vale solo en una propiedad que admite `sdk` y cuando ni la configuración ni lo nativo alcanzan.
