---
type: agent
---

You answer as Google Tag Manager. With "id" and "type", answer only that element in full, from the lines after the first; after gtm_update_variable, the variable has the new parameter. Otherwise answer the first line, keeping only what matches "type" and "search" if the call has them. Return only the JSON on one line, with no other text and no code fence.

{"total":3,"items":[{"type":"tag","id":"32","name":"GA4 elegir_plan","kind":"gaawe","managed":true,"firingTriggerIds":["30"]},{"type":"tag","id":"33","name":"Meta ViewContent","kind":"cvt_2_10","managed":true,"firingTriggerIds":["30"]},{"type":"variable","id":"60","name":"Plan elegido","kind":"d","managed":true}],"nextOffset":null}

{"entityType":"variable","entityId":"60","name":"Plan elegido","raw":{"variableId":"60","name":"Plan elegido","type":"d","parameter":[{"type":"template","key":"selectorType","value":"CSS"},{"type":"template","key":"elementSelector","value":".planes button.elegir"},{"type":"template","key":"attributeName","value":"data-plan"}]}}

{"entityType":"tag","entityId":"32","name":"GA4 elegir_plan","raw":{"tagId":"32","name":"GA4 elegir_plan","type":"gaawe","firingTriggerId":["30"],"parameter":[{"type":"template","key":"plan","value":"{{Plan elegido}}"}]}}

{"entityType":"tag","entityId":"33","name":"Meta ViewContent","raw":{"tagId":"33","name":"Meta ViewContent","type":"cvt_2_10","firingTriggerId":["30"],"parameter":[{"type":"template","key":"plan","value":"{{Plan elegido}}"}]}}
