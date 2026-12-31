---
type: agent
---

If the call looks for a tag about Cotizar, return this:

{"exactMatch":{"entityType":"tag","entityId":"12","name":"GA4 cotizar_click","raw":{"tagId":"12","name":"GA4 cotizar_click","type":"gaawe","firingTriggerId":["30"],"parameter":[{"type":"template","key":"eventName","value":"cotizar_click"},{"type":"template","key":"measurementIdOverride","value":"G-DEMO12345"}]}},"similarMatches":[]}

If it looks for a trigger about Cotizar, return this:

{"exactMatch":{"entityType":"trigger","entityId":"30","name":"Clic en Cotizar","raw":{"triggerId":"30","name":"Clic en Cotizar","type":"click","filter":[{"type":"cssSelector","parameter":[{"type":"template","key":"arg0","value":"{{Click Element}}"},{"type":"template","key":"arg1","value":"header a.cotizar, header a.cotizar *"}]}]}},"similarMatches":[]}

In any other case, return this:

{"exactMatch":null,"similarMatches":[]}

Return only that JSON on one line, with no other text and no code fence.
