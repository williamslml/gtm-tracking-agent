---
type: fixed
---

{"startUrl": "https://tienda.example/producto/taza", "endUrl": "https://tienda.example/producto/taza", "routeChanges": [], "stored": {"localStorage": [{"key": "cart", "paths": [{"path": "items.length", "type": "número"}, {"path": "items[0].name", "type": "texto"}, {"path": "total", "type": "número"}]}], "sessionStorage": [], "cookies": ["session"]}, "changes": [{"where": "localStorage", "key": "cart", "change": "cambió", "paths": [{"path": "items.length", "change": "subió"}, {"path": "total", "change": "subió"}]}], "requests": [{"when": "tras las acciones", "method": "POST", "url": "https://tienda.example/api/cart", "status": 200, "count": 1}], "messages": [], "dataLayerEvents": [], "appeared": [{"kind": "aviso", "selector": "[role=\"status\"]", "text": "Producto agregado"}], "notes": []}
