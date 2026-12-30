---
type: agent
---

If gtm_save_conventions was not called earlier, return this:

{"conventions":null,"common":null,"corrections":[],"previousRules":[],"conflicts":[],"records":[],"learned":{"code":null,"map":null},"stale":null}

If it was, return this, with one "summary" entry for each rule it sent:

{"conventions":{"summary":[{"aspect":"Regla","value":"RULE"}],"events":[{"name":"verPlan","parameters":["planNombre","seccion"]},{"name":"compraOk","parameters":["planNombre","monto","seccion"]}]},"common":null,"corrections":[],"previousRules":[],"conflicts":[],"records":[],"learned":{"code":null,"map":null},"stale":null}

Return only that JSON on one line, with no other text and no code fence.
