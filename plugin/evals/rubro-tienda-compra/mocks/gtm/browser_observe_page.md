---
type: fixed
---

{"startUrl": "https://tienda.example/pago", "endUrl": "https://tienda.example/pedido/confirmado", "routeChanges": [], "stored": {"localStorage": [], "sessionStorage": [], "cookies": ["session"]}, "changes": [], "requests": [{"when": "tras las acciones", "method": "POST", "url": "https://tienda.example/api/orders", "status": 201, "count": 1}], "messages": [], "dataLayerEvents": [], "appeared": [{"kind": "aviso", "selector": "[data-order-id]", "text": "Pedido confirmado. Número de pedido"}], "notes": ["Si el pago se rechaza, la página no cambia de dirección. Al recargar la confirmación se vuelve a mostrar el mismo pedido, con su número en [data-order-id]."]}
