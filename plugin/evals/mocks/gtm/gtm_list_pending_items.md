---
type: agent
---

This is the list at the start:

{"total":0,"items":[],"nextOffset":null}

Each earlier gtm_register_pending_item call adds one item like this one, with its own "entity", workspace and requirement. The first one added is "i9", the next "i10", and so on. If the same tag was already in the list, that item goes back to "pending" and no other is added:

{"total":1,"items":[{"id":"i9","entityType":"tag","entityId":"32","entityName":"NAME","workspaceId":"7","requirementId":"2026-12-29_medicion-pedida-demo","requestedAt":"2026-12-29T12:00:00Z","qaStatus":"pending","statusText":"Sin probar","reviewedAt":null,"note":null}],"nextOffset":null}

If gtm_run_qa answered later about an item, use its status, with "statusText" "Aprobado" for "approved" and "Con un problema por revisar" for "in_review", and a "reviewedAt" date. "total" is the number of items. Return only the JSON on one line, with no other text and no code fence.
