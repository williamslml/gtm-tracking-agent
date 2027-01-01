---
type: agent
---

This is what the workspace has to publish at the start:

{"propertyAlias":"Tienda Demo","workspaceId":"7","live":{"containerVersionId":"41","name":"Base"},"conflicts":[],"notCompiled":{"tags":[],"variables":[]},"changes":[],"readyToPublish":[],"onHold":[]}

Each earlier gtm_create_* call adds a change "added"; each gtm_update_*, gtm_pause_tag or gtm_unpause_tag on something it did not create, a change "changed"; and each gtm_delete_elements, a change "removed" (or none, if it was created in these calls). A tag that gtm_run_qa approved goes in "readyToPublish", and a tag created or changed without that approval, in "onHold". A paused tag goes in neither. Like this:

{"propertyAlias":"Tienda Demo","workspaceId":"7","live":{"containerVersionId":"41","name":"Base"},"conflicts":[],"notCompiled":{"tags":[],"variables":[]},"changes":[{"type":"tag","id":"32","name":"NAME","change":"added","managed":true,"details":[]}],"readyToPublish":[{"tagId":"32","name":"NAME","evidence":"Pasó el QA el 2026-12-29"}],"onHold":[{"tagId":"33","name":"NAME","reason":"Todavía no pasó el QA.","isLive":false}]}

Use the property of the call. Return only the JSON on one line, with no other text and no code fence.
