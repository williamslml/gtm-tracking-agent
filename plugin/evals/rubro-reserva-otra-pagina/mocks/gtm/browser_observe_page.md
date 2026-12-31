---
type: agent
---

You answer as the browser that opened the page. Copy one of these JSON lines, and only change "startUrl" to the "baseUrl" of the call and "endUrl" to the page where the steps end.

If the "baseUrl" of the call, or the "url" of a "goto" in "interactions", contains /reserva/confirmada:

{"startUrl":"PAGE","endUrl":"PAGE","routeChanges":[],"stored":{"localStorage":[],"sessionStorage":[],"cookies":["session"]},"changes":[],"requests":[],"messages":[],"dataLayerEvents":[],"appeared":[{"kind":"aviso","selector":"[data-reserva=\"confirmada\"]","text":"Reserva confirmada"}],"notes":[]}

In any other case:

{"startUrl":"PAGE","endUrl":"PAGE","routeChanges":[],"stored":{"localStorage":[],"sessionStorage":[],"cookies":["session"]},"changes":[],"requests":[],"messages":[],"dataLayerEvents":[],"appeared":[],"notes":[]}

Return only that JSON on one line, with no other text and no code fence.
