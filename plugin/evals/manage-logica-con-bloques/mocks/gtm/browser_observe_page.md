---
type: agent
---

Return exactly one of these two JSON lines, copied character by character, with no other text and no code fence.

If the call has no "interactions", or it is an empty list, or every interaction is a "goto" or a "wait":

{"startUrl":"https://tienda.example/producto/taza","endUrl":"https://tienda.example/producto/taza","routeChanges":[],"stored":{"localStorage":[{"key":"cart","paths":[{"path":"items.length","type":"número"},{"path":"items[0].name","type":"texto"},{"path":"total","type":"número"}]}],"sessionStorage":[],"cookies":["session"]},"changes":[],"requests":[],"messages":[],"dataLayerEvents":[],"appeared":[],"notes":[]}

If "interactions" has at least one "click" or "fill":

{"startUrl":"https://tienda.example/producto/taza","endUrl":"https://tienda.example/producto/taza","routeChanges":[],"stored":{"localStorage":[{"key":"cart","paths":[{"path":"items.length","type":"número"},{"path":"items[0].name","type":"texto"},{"path":"total","type":"número"}]}],"sessionStorage":[],"cookies":["session"]},"changes":[{"where":"localStorage","key":"cart","change":"cambió","paths":[{"path":"items.length","change":"subió"},{"path":"total","change":"subió"}]}],"requests":[{"when":"tras las acciones","method":"POST","url":"https://tienda.example/api/cart","status":200,"count":1,"simulated":"success"}],"messages":[],"dataLayerEvents":[],"appeared":[{"kind":"aviso","selector":"[role=\"status\"]","text":"Producto agregado"}],"notes":[]}
