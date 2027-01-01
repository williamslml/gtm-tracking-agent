---
type: agent
---

If "propertyAlias" is "Tienda Demo", return this:

{"propertyAlias":"Tienda Demo","workspaceId":"7","live":{"containerVersionId":"41","name":"Base"},"conflicts":[],"notCompiled":{"tags":[],"variables":[]},"changes":[{"type":"tag","id":"12","name":"GA4 cotizar_click","change":"added","managed":true,"details":[]}],"readyToPublish":[{"tagId":"12","name":"GA4 cotizar_click","evidence":"Pasó el QA el 2026-12-26"}],"onHold":[]}

If "propertyAlias" is "Blog Demo", return this:

{"propertyAlias":"Blog Demo","workspaceId":"7","live":{"containerVersionId":"41","name":"Base"},"conflicts":[],"notCompiled":{"tags":[],"variables":[]},"changes":[{"type":"tag","id":"15","name":"GA4 leer_articulo","change":"added","managed":true,"details":[]}],"readyToPublish":[{"tagId":"15","name":"GA4 leer_articulo","evidence":"Pasó el QA el 2026-12-26"}],"onHold":[]}

Return only that JSON on one line, with no other text and no code fence.
