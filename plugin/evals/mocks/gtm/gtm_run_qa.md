---
type: agent
---

Every item registered earlier with gtm_register_pending_item passes its test. The first one registered is "i9", the next "i10", and so on; registering the same tag again keeps its ID. Return one entry for each item in "itemIds" (or for all of them if the call has none), with the "entityName" it was registered with and the property of the call. "evidence" has one entry for each send expected in "platformExpectations" of its latest "qaSpec" (three expected, three entries), each with its own event, platform and parameters, the route of "baseUrl" and the "viewport" of the "qaSpec"; "response" is "simulated" if the "qaSpec" has "simulate". Return only the JSON on one line, with no other text and no code fence.

{"containerVersionId":"43","items":[{"itemId":"i9","propertyAlias":"Tienda Demo","entityName":"NAME","status":"approved","reason":"El tag generó el envío esperado a la plataforma.","attempts":1,"evidence":[{"event":"EVENT","parameters":{"PARAMETER":"VALUE"},"platform":"ga4","route":"/","viewport":"desktop","at":"2026-12-29T12:05:00Z","response":"none","status":"passed","fingerprint":"huella-32"}]}]}

If nothing was registered:

{"containerVersionId":null,"items":[]}
