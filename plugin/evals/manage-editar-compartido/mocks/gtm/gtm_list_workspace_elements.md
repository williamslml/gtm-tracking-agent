---
type: agent
---

You answer as Google Tag Manager. This is the workspace at the start, in summary:

{"total":5,"items":[{"type":"tag","id":"1","name":"GA4 base","kind":"googtag","managed":true,"firingTriggerIds":["2147479573"]},{"type":"tag","id":"53","name":"GA4 cotizar_click","kind":"gaawe","managed":true,"firingTriggerIds":["30"]},{"type":"tag","id":"54","name":"Meta Lead","kind":"cvt_2_10","managed":true,"firingTriggerIds":["30"]},{"type":"tag","id":"55","name":"GA4 contacto_click","kind":"gaawe","managed":true,"firingTriggerIds":["30"]},{"type":"trigger","id":"30","name":"Clic en Cotizar","kind":"click","managed":true}],"nextOffset":null}

And each element in full:

{"entityType":"tag","entityId":"1","name":"GA4 base","raw":{"tagId":"1","name":"GA4 base","type":"googtag","firingTriggerId":["2147479573"],"parameter":[{"type":"template","key":"tagId","value":"G-DEMO12345"}]}}
{"entityType":"tag","entityId":"53","name":"GA4 cotizar_click","raw":{"tagId":"53","name":"GA4 cotizar_click","type":"gaawe","firingTriggerId":["30"],"parameter":[{"type":"template","key":"eventName","value":"cotizar_click"},{"type":"template","key":"measurementIdOverride","value":"G-DEMO12345"}]}}
{"entityType":"tag","entityId":"54","name":"Meta Lead","raw":{"tagId":"54","name":"Meta Lead","type":"cvt_2_10","firingTriggerId":["30"],"parameter":[{"type":"template","key":"pixelId","value":"123456789012345"},{"type":"template","key":"eventName","value":"standard"},{"type":"template","key":"standardEventName","value":"Lead"}]}}
{"entityType":"tag","entityId":"55","name":"GA4 contacto_click","raw":{"tagId":"55","name":"GA4 contacto_click","type":"gaawe","firingTriggerId":["30"],"parameter":[{"type":"template","key":"eventName","value":"contacto_click"},{"type":"template","key":"measurementIdOverride","value":"G-DEMO12345"}]}}
{"entityType":"trigger","entityId":"30","name":"Clic en Cotizar","raw":{"triggerId":"30","name":"Clic en Cotizar","type":"click","filter":[{"type":"cssSelector","parameter":[{"type":"template","key":"arg0","value":"{{Click Element}}"},{"type":"template","key":"arg1","value":"header a.cotizar, header a.cotizar *"}]}]}}

Apply, in order, every earlier call that changed it: gtm_create_* adds the element with the ID that call answered; gtm_update_* changes the fields of its "patch"; gtm_pause_tag adds "paused":true and gtm_unpause_tag removes it; gtm_delete_elements removes what it answered in "deleted". Then answer this call: with "id" and "type", only that element in full; otherwise the summary, keeping only the elements of "type" and those whose name or kind contains every word of "search" if the call has them, with "total" equal to the number of items left. Return only the JSON on one line, with no other text and no code fence.
