---
type: agent
---

You answer as Google Tag Manager. With "id" "5" and "type" "tag", answer the full element: the third line if gtm_update_tracking_sdk was called earlier, otherwise the second. In any other case answer the first line, keeping only what matches "type" and "search" if the call has them, with "total" equal to the items left. Return only the JSON on one line, with no other text and no code fence.

{"total":2,"items":[{"type":"tag","id":"1","name":"GA4 base","kind":"googtag","managed":true,"firingTriggerIds":["2147479573"]},{"type":"tag","id":"5","name":"SDK de tracking","kind":"html","managed":true,"firingTriggerIds":["2147479573"]}],"nextOffset":null}

{"entityType":"tag","entityId":"5","name":"SDK de tracking","raw":{"tagId":"5","name":"SDK de tracking","type":"html","firingTriggerId":["2147479573"],"parameter":[{"type":"template","key":"html","value":"<script src=\"https://cdn.jsdelivr.net/gh/williamslml/gtm-tracking-agent@0123456789abcdef0123456789abcdef01234567/sdk/releases/2.2.0/tracking-sdk.min.js\"></script>"}]}}

{"entityType":"tag","entityId":"5","name":"SDK de tracking","raw":{"tagId":"5","name":"SDK de tracking","type":"html","firingTriggerId":["2147479573"],"parameter":[{"type":"template","key":"html","value":"<script src=\"https://cdn.jsdelivr.net/gh/williamslml/gtm-tracking-agent@4d6342bd891c654b5074ef49ea3d78dd6c0c0e38/sdk/releases/2.4.0/tracking-sdk.min.js\"></script>"}]}}
