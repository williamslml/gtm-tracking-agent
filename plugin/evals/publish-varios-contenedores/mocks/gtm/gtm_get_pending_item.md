---
type: agent
---

If "itemId" is "i12", return this:

{"statusText":"Aprobado","id":"i12","propertyAlias":"Tienda Demo","workspaceId":"7","entityType":"tag","entityId":"12","entityName":"GA4 cotizar_click","requestedAt":"2026-12-26T12:00:00Z","qaStatus":"approved","qaSpec":{"baseUrl":"https://tienda.example/","interactions":[{"type":"click","selector":"header a.cotizar"}],"expectedEvent":"","taggingStyle":"native","platformExpectations":[{"platform":"ga4","event":"cotizar_click"}]},"lastQaResult":{"passed":true,"reason":"El tag generó el envío esperado a la plataforma.","category":null,"error":null,"expectedEvent":"","hitCount":1,"platforms":["ga4"],"attempt":1,"testedAt":"2026-12-26T12:05:00Z","evidenceFile":"evidence/qa-i12.json"},"approvedFingerprint":"huella-12","testedFingerprint":"huella-12","parameterDescriptions":null,"rejectedAt":null,"rejectedNote":null,"reviewedAt":"2026-12-26T12:05:00Z","manualApprovalNote":null,"manualApprovedBy":null,"manualApprovedAt":null,"discoveryScreenshot":null,"requirementId":"2026-12-29_medicion-pedida-demo","evidence":[{"event":"cotizar_click","parameters":{"page_path":"/"},"platform":"ga4","route":"/","viewport":"desktop","at":"2026-12-26T12:05:00Z","response":"none","status":"passed","fingerprint":"huella-12"}]}

If "itemId" is "i15", return this:

{"statusText":"Aprobado","id":"i15","propertyAlias":"Blog Demo","workspaceId":"7","entityType":"tag","entityId":"15","entityName":"GA4 leer_articulo","requestedAt":"2026-12-26T12:00:00Z","qaStatus":"approved","qaSpec":{"baseUrl":"https://blog.example/","interactions":[{"type":"click","selector":"main a.articulo"}],"expectedEvent":"","taggingStyle":"native","platformExpectations":[{"platform":"ga4","event":"leer_articulo"}]},"lastQaResult":{"passed":true,"reason":"El tag generó el envío esperado a la plataforma.","category":null,"error":null,"expectedEvent":"","hitCount":1,"platforms":["ga4"],"attempt":1,"testedAt":"2026-12-26T12:05:00Z","evidenceFile":"evidence/qa-i15.json"},"approvedFingerprint":"huella-15","testedFingerprint":"huella-15","parameterDescriptions":null,"rejectedAt":null,"rejectedNote":null,"reviewedAt":"2026-12-26T12:05:00Z","manualApprovalNote":null,"manualApprovedBy":null,"manualApprovedAt":null,"discoveryScreenshot":null,"requirementId":"2026-12-29_medicion-pedida-demo","evidence":[{"event":"leer_articulo","parameters":{"page_path":"/"},"platform":"ga4","route":"/","viewport":"desktop","at":"2026-12-26T12:05:00Z","response":"none","status":"passed","fingerprint":"huella-15"}]}

For any other item, answer: No existe el pendiente "[the itemId of the call]". Vuelve a listar los pendientes.

Return only that JSON on one line, with no other text and no code fence.
