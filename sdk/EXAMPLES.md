# Ejemplos

Eventos completos para copiar y adaptar. Cambia los selectores, las rutas y los nombres por los de tu sitio. Cada campo está explicado en [Configuración](CONFIGURATION.md).

Todos van después del [código de instalación](README.md#instalar). En GTM, en una etiqueta HTML personalizada con el activador **Page View** y dentro de `<script>`.

## Clic en un botón

```js
window.tracker.registerEvent({
  id: 'cotizar_hero',
  name: 'cta_click',
  trigger: 'click',
  selector: '[data-cta="cotizar"]',
  parameters: [
    { key: 'link_text', source: 'innerText' },
    { key: 'section', source: 'fixed', value: 'hero' }
  ]
});
```

## Formulario enviado con éxito

El envío solo dice que alguien lo intentó. La señal de éxito es el aviso que muestra el sitio.

```js
window.tracker.registerEvent({
  id: 'contacto_enviado',
  name: 'generate_lead',
  trigger: 'element-visible',
  selector: '.form-success',
  frequency: { max: 1, per: 'page' },
  parameters: [
    { key: 'form_id', source: 'fixed', value: 'contacto' }
  ]
});
```

## Compra

Sale una vez por pedido, aunque se recargue la página de gracias: recuerda el último número y no lo repite.

```js
window.tracker.registerEvent({
  id: 'compra',
  name: 'purchase',
  eventType: 'ecommerce',
  trigger: 'element-visible',
  selector: '#order',
  when: [{ value: { source: 'data-attribute', value: 'orderId' }, notEquals: { remembered: 'ultimo_pedido' } }],
  remember: [{ as: 'ultimo_pedido', source: 'data-attribute', value: 'orderId' }],
  parameters: [
    { key: 'transaction_id', source: 'data-attribute', value: 'orderId', paramType: 'ecommerce' },
    { key: 'value', source: 'innerText', targetSelector: '#order .total', paramType: 'ecommerce' },
    { key: 'currency', source: 'fixed', value: 'USD', paramType: 'ecommerce' }
  ]
});
```

## Respuesta del servidor

```js
window.tracker.registerEvent({
  id: 'registro_aceptado',
  name: 'sign_up',
  trigger: 'http-request',
  xhrConfig: { endpoint: '/api/register', method: 'POST', statusCodes: [200, 201] },
  parameters: [
    { key: 'plan', source: 'httpResponseData', value: 'user.plan' }
  ]
});
```

## Mensaje de un iframe

`origins` limita de quién se acepta el mensaje. No lo quites.

```js
window.tracker.registerEvent({
  id: 'chat_iniciado',
  name: 'chat_start',
  trigger: 'postmessage',
  postMessageConfig: {
    messageType: 'CHAT_STARTED',
    typeKey: 'payload.eventType',
    origins: ['https://chat.ejemplo.com']
  },
  parameters: [
    { key: 'topic', source: 'postMessageData', value: 'payload.topic' }
  ]
});
```

## Pantallas de una aplicación

Cuenta la carga y cada navegación sin recarga.

```js
window.tracker.registerEvent({
  id: 'pantalla',
  name: 'screen_view',
  trigger: 'page-view',
  filters: { pageFilter: { enabled: true, paths: ['/'], matchType: 'contains', spa: true } },
  parameters: [
    { key: 'screen_path', source: 'pagePath' }
  ]
});
```

## Solo si se cumple una condición

```js
window.tracker.registerEvent({
  id: 'carrito_grande',
  name: 'high_value_checkout',
  trigger: 'click',
  selector: '[data-action="checkout"]',
  when: [
    { value: { source: 'innerText', targetSelector: '.cart-total' }, atLeast: 100 }
  ],
  parameters: [
    { key: 'value', source: 'innerText', targetSelector: '.cart-total' }
  ]
});
```

## Flujo con pasos y plazo

El primer paso abre el recorrido. Si llega a la página de gracias, sale `purchase_flow_done`. Si pasan 30 minutos sin llegar, sale `cart_abandoned` la próxima vez que la persona esté en el sitio.

```js
window.tracker.registerEvent({
  id: 'carrito',
  name: 'purchase_flow_done',
  steps: [
    {
      trigger: 'click',
      selector: '[data-action="add-to-cart"]',
      remember: [{ as: 'producto', source: 'innerText', elementSelector: '.card', childSelector: '.name' }]
    },
    {
      trigger: 'page-view',
      filters: { pageFilter: { enabled: true, paths: ['/gracias'], matchType: 'exact', spa: true } }
    }
  ],
  within: 1800000,
  otherwise: {
    name: 'cart_abandoned',
    parameters: [{ key: 'item_name', source: 'remembered', value: 'producto' }]
  },
  parameters: [
    { key: 'item_name', source: 'remembered', value: 'producto' }
  ]
});
```

## La tercera vez que algo falla

El primer evento solo cuenta. El segundo mide cuando el contador llega a tres.

```js
window.tracker.registerEvent({
  id: 'cuenta_errores',
  name: 'login_error_count',
  emit: false,
  trigger: 'element-visible',
  selector: '[role="alert"]',
  remember: [{ as: 'errores', increment: 1, scope: 'session' }],
  parameters: []
});

window.tracker.registerEvent({
  id: 'tercer_error',
  name: 'login_blocked',
  trigger: 'element-visible',
  selector: '[role="alert"]',
  when: [{ value: { remembered: 'errores' }, atLeast: 3 }],
  frequency: { max: 1, per: 'session' },
  parameters: []
});
```

## Cierre de sesión que limpia todo

Borra lo recordado y cierra los flujos abiertos, para no mezclar a dos personas en el mismo navegador.

```js
window.tracker.registerEvent({
  id: 'salir',
  name: 'logout',
  trigger: 'click',
  selector: '[data-action="logout"]',
  cleanup: { forget: 'all', reset: 'all' },
  parameters: []
});
```
