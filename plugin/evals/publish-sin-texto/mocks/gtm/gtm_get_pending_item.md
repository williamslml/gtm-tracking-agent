---
type: agent
---

If "itemId" is "i12", return this:

{"statusText":"Aprobado","id":"i12","propertyAlias":"Tienda Demo","workspaceId":"7","entityType":"tag","entityId":"12","entityName":"GA4 cotizar_click","requestedAt":"2026-12-26T12:00:00Z","qaStatus":"approved","qaSpec":{"baseUrl":"https://tienda.example/","interactions":[{"type":"click","selector":"header a.cotizar"}],"expectedEvent":"","taggingStyle":"native","platformExpectations":[{"platform":"ga4","event":"cotizar_click"}]},"lastQaResult":{"passed":true,"reason":"El tag generó el envío esperado a la plataforma.","category":null,"error":null,"expectedEvent":"","hitCount":1,"platforms":["ga4"],"attempt":1,"testedAt":"2026-12-26T12:05:00Z","evidenceFile":"evidence/qa-i12.json"},"approvedFingerprint":"huella-12","testedFingerprint":"huella-12","parameterDescriptions":null,"rejectedAt":null,"rejectedNote":null,"reviewedAt":"2026-12-26T12:05:00Z","manualApprovalNote":null,"manualApprovedBy":null,"manualApprovedAt":null,"discoveryScreenshot":null,"requirementId":"2026-12-29_medicion-pedida-demo","evidence":[{"event":"cotizar_click","parameters":{"page_path":"/"},"platform":"ga4","route":"/","viewport":"desktop","at":"2026-12-26T12:05:00Z","response":"none","status":"passed","fingerprint":"huella-12"}]}

If "itemId" is "i13", return this:

{"statusText":"Con un problema por revisar","id":"i13","propertyAlias":"Tienda Demo","workspaceId":"7","entityType":"tag","entityId":"13","entityName":"GA4 ver_catalogo","requestedAt":"2026-12-26T12:00:00Z","qaStatus":"in_review","qaSpec":{"baseUrl":"https://tienda.example/","interactions":[{"type":"click","selector":"header a.catalogo"}],"expectedEvent":"","taggingStyle":"native","platformExpectations":[{"platform":"ga4","event":"ver_catalogo"}]},"lastQaResult":{"passed":false,"reason":"El evento esperado no llegó después de 3 intentos. Revisa el trigger, corrígelo y vuelve a probar.","category":"misconfigured_trigger_or_dynamic_render","error":null,"expectedEvent":"","hitCount":0,"platforms":[],"attempt":3,"testedAt":"2026-12-26T12:05:00Z","evidenceFile":"evidence/qa-i13.json"},"approvedFingerprint":null,"testedFingerprint":"huella-13","parameterDescriptions":null,"rejectedAt":null,"rejectedNote":null,"reviewedAt":"2026-12-26T12:05:00Z","manualApprovalNote":null,"manualApprovedBy":null,"manualApprovedAt":null,"discoveryScreenshot":null,"requirementId":"2026-12-29_medicion-pedida-demo","evidence":[{"event":"ver_catalogo","parameters":{"page_path":"/"},"platform":"ga4","route":"/","viewport":"desktop","at":"2026-12-26T12:05:00Z","response":"none","status":"failed","fingerprint":"huella-13"}]}

For any other item, answer: No existe el pendiente "[the itemId of the call]". Vuelve a listar los pendientes.

Return only that JSON on one line, with no other text and no code fence.
