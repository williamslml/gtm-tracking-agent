---
description: Tienda, la compra se mide al confirmarse y una recarga no la duplica
max_turns: 45
timeout_seconds: 600
allowed_tools: [Read, Glob, Grep, Skill]
---

En Tienda Demo quiero medir las compras en GA4. Se paga en https://tienda.example/pago. Nuestro desarrollador dice que, si el pago se acepta, el sitio pasa a /pedido/confirmado, con el número de pedido en [data-order-id], el total sin símbolos en [data-order-total] y la moneda en [data-order-currency], y que al recargar esa página se ve el mismo pedido.
