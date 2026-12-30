---
type: agent
---

Return the item the call asks for, with what was registered earlier in gtm_register_pending_item: the first one is "i9", the next "i10", and so on; registering the same tag again keeps its ID, and its new "qaSpec" replaces the old one. Copy "qaSpec", the entity, the workspace and the requirement from that call. Before gtm_run_qa answers about it, it is as here:

{"statusText":"Sin probar","id":"i9","propertyAlias":"Tienda Demo","workspaceId":"7","entityType":"tag","entityId":"32","entityName":"NAME","requestedAt":"2026-12-26T12:00:00Z","qaStatus":"pending","qaSpec":{"baseUrl":"https://tienda.example/","interactions":[],"expectedEvent":""},"lastQaResult":null,"approvedFingerprint":null,"testedFingerprint":null,"parameterDescriptions":null,"rejectedAt":null,"rejectedNote":null,"reviewedAt":null,"manualApprovalNote":null,"manualApprovedBy":null,"manualApprovedAt":null,"discoveryScreenshot":null,"requirementId":"2026-12-29_medicion-pedida-demo"}

After gtm_run_qa approves it, "qaStatus" is "approved", "statusText" is "Aprobado", "reviewedAt" has a date, and "evidence" has one entry like this one for each hit expected in "platformExpectations" (so three expected, three entries), each with its own event, platform, parameters, route and the "viewport" of the "qaSpec":

{"statusText":"Aprobado","id":"i9","propertyAlias":"Tienda Demo","workspaceId":"7","entityType":"tag","entityId":"32","entityName":"NAME","requestedAt":"2026-12-26T12:00:00Z","qaStatus":"approved","qaSpec":{"baseUrl":"https://tienda.example/","interactions":[],"expectedEvent":""},"lastQaResult":{"passed":true,"reason":"El tag generó el envío esperado a la plataforma.","category":null,"error":null,"expectedEvent":"","hitCount":1,"platforms":[],"attempt":1,"testedAt":"2026-12-26T12:05:00Z","evidenceFile":"evidence/qa-i9.json"},"approvedFingerprint":"huella-32","testedFingerprint":"huella-32","parameterDescriptions":null,"rejectedAt":null,"rejectedNote":null,"reviewedAt":"2026-12-26T12:05:00Z","manualApprovalNote":null,"manualApprovedBy":null,"manualApprovedAt":null,"discoveryScreenshot":null,"requirementId":"2026-12-29_medicion-pedida-demo","evidence":[{"event":"EVENT","parameters":{"page_path":"/"},"platform":"ga4","route":"/","viewport":"desktop","at":"2026-12-26T12:05:00Z","response":"none","status":"passed","fingerprint":"huella-32"}]}

If that item was not registered, answer: No existe el pendiente "[the itemId of the call]". Vuelve a listar los pendientes. Otherwise, return only the json on one line, with no other text and no code fence.
