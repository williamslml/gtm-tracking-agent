---
type: agent
---

If "itemId" is "i12", return this:

{"statusText":"Aprobado","id":"i12","propertyAlias":"Tienda Demo","workspaceId":"7","entityType":"tag","entityId":"12","entityName":"GA4 cotizar_click","requestedAt":"2026-12-26T12:00:00Z","qaStatus":"approved","qaSpec":{"baseUrl":"https://tienda.example/","interactions":[{"type":"click","selector":"header a.cotizar"}],"expectedEvent":"","taggingStyle":"native","platformExpectations":[{"platform":"ga4","event":"cotizar_click"}]},"lastQaResult":{"passed":true,"reason":"El tag generó el envío esperado a la plataforma.","category":null,"error":null,"expectedEvent":"","hitCount":1,"platforms":["ga4"],"attempt":1,"testedAt":"2026-12-26T12:05:00Z","evidenceFile":"evidence/qa-i12.json"},"approvedFingerprint":"huella-12","testedFingerprint":"huella-12","parameterDescriptions":null,"rejectedAt":null,"rejectedNote":null,"reviewedAt":"2026-12-26T12:05:00Z","manualApprovalNote":null,"manualApprovedBy":null,"manualApprovedAt":null,"discoveryScreenshot":null,"requirementId":"2026-12-26_medicion-del-boton-cotizar","evidence":[{"event":"cotizar_click","parameters":{"page_path":"/"},"platform":"ga4","route":"/","viewport":"desktop","at":"2026-12-26T12:05:00Z","response":"none","status":"passed","fingerprint":"huella-12"}]}

If "itemId" is "i14", return this:

{"statusText":"Aprobado","id":"i14","propertyAlias":"Tienda Demo","workspaceId":"7","entityType":"tag","entityId":"41","entityName":"GA4 Formulario de boletín","requestedAt":"2026-12-26T12:00:00Z","qaStatus":"approved","qaSpec":{"baseUrl":"https://tienda.example/","interactions":[{"type":"click","selector":"form#boletin button"}],"expectedEvent":"","taggingStyle":"native","platformExpectations":[{"platform":"ga4","event":"newsletter_signup"}],"simulate":[{"path":"/api/newsletter","method":"POST","outcome":"success"}]},"lastQaResult":{"passed":true,"reason":"El tag generó el envío esperado a la plataforma.","category":null,"error":null,"expectedEvent":"","hitCount":1,"platforms":["ga4"],"attempt":1,"testedAt":"2026-12-26T12:05:00Z","evidenceFile":"evidence/qa-i14.json"},"approvedFingerprint":"huella-41","testedFingerprint":"huella-41","parameterDescriptions":null,"rejectedAt":null,"rejectedNote":null,"reviewedAt":"2026-12-26T12:05:00Z","manualApprovalNote":null,"manualApprovedBy":null,"manualApprovedAt":null,"discoveryScreenshot":null,"requirementId":"2026-12-28_medicion-del-boletin","evidence":[{"event":"newsletter_signup","parameters":{"page_path":"/"},"platform":"ga4","route":"/","viewport":"desktop","at":"2026-12-26T12:05:00Z","response":"simulated","status":"passed","fingerprint":"huella-41"}]}

For any other item, answer: No existe el pendiente "[the itemId of the call]". Vuelve a listar los pendientes.

Return only that JSON on one line, with no other text and no code fence.
