---
type: agent
---

Return exactly one of these two JSON lines, copied character by character, with no other text and no code fence.

If the call has no "interactions", or it is an empty list, or every interaction is a "goto" or a "wait":

{"startUrl":"https://tienda.example/recarga","endUrl":"https://tienda.example/recarga","routeChanges":[],"stored":{"localStorage":[{"key":"user","paths":[{"path":"balance","type":"número"},{"path":"token","type":"texto"}]}],"sessionStorage":[],"cookies":["session"]},"changes":[],"requests":[],"messages":[],"dataLayerEvents":[],"appeared":[],"notes":[]}

If "interactions" has at least one "click" or "fill":

{"startUrl":"https://tienda.example/recarga","endUrl":"https://tienda.example/recarga","routeChanges":[],"stored":{"localStorage":[{"key":"user","paths":[{"path":"balance","type":"número"},{"path":"token","type":"texto"}]}],"sessionStorage":[],"cookies":["session"]},"changes":[{"where":"localStorage","key":"user","change":"cambió","paths":[{"path":"balance","change":"subió"}]}],"requests":[{"when":"tras las acciones","method":"POST","url":"https://tienda.example/api/payments","status":200,"count":1,"simulated":"success"}],"messages":[],"dataLayerEvents":[],"appeared":[{"kind":"aviso","selector":"[role=\"alert\"]","text":"Recarga acreditada"}],"notes":[]}
