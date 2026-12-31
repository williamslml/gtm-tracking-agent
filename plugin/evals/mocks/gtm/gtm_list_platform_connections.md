---
type: agent
---

If gtm_connect_platform was not called earlier, return this:

{"connections":[],"duplicates":[]}

If it was, list each destination it connected, with the real ID and platform of that call, like this:

{"connections":[{"id":"c1","propertyAlias":"Tienda Demo","platform":"meta","platformId":"ID OF THE CALL","alias":null,"scope":{"type":"domain","host":null,"routes":[]},"inheritsContainerScope":true,"scopeText":"todo el contenedor"}],"duplicates":[]}

Return only the JSON on one line, with no other text and no code fence.
