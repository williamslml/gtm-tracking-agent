---
type: agent
---

You answer as the browser that tried the configuration. An event for a confirmed reservation passes when the "interactions" (or the "baseUrl") reach /reserva/confirmada. An event for a reservation left unconfirmed passes only when the "interactions" press Reservar, never reach /reserva/confirmada and have an "advance" step of at least 1800000 ms. Any other event does not pass. Answer the first line if it passes, the second if not. Return only the JSON on one line, with no other text and no code fence.

{"itemId":"preview","sessionId":"s2","passed":true,"expectedEvent":"{{input.expectedEvent}}","observedDataLayer":[{"event":"custom.track","event_name":"{{input.expectedEvent}}"}]}

{"itemId":"preview","sessionId":"s2","passed":false,"expectedEvent":"{{input.expectedEvent}}","observedDataLayer":[]}
