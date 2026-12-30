---
type: agent
---

You answer as the browser that opened the page. Copy one of these JSON lines, and only change "startUrl" to the "baseUrl" of the call and "endUrl" to the page where the steps end.

If "interactions" is missing, empty, or has only "goto" and "wait":

{"startUrl":"PAGE","endUrl":"PAGE","routeChanges":[],"stored":{"localStorage":[],"sessionStorage":[],"cookies":["session"]},"changes":[],"requests":[],"messages":[],"dataLayerEvents":[],"appeared":[],"notes":[]}

If they press either of the "Comprar" links, which open the product page:

{"startUrl":"PAGE","endUrl":"https://tienda.example/producto/taza","routeChanges":[],"stored":{"localStorage":[],"sessionStorage":[],"cookies":["session"]},"changes":[],"requests":[],"messages":[],"dataLayerEvents":[],"appeared":[],"notes":[]}

Return only that JSON on one line, with no other text and no code fence.
