<!-- Generado desde sdk/CONFIGURATION.md. No lo edites a mano. -->

# Lógica de un evento del SDK

Continúa [event-config.md](event-config.md).

## Bloques de lógica

Se combinan libremente.

**Condiciones.** `when` es una lista: el evento sale solo si se cumplen todas.

```js
when: [
  { value: { source: 'value', targetSelector: '#monto' }, atLeast: 100 },
  { any: [{ value: { source: 'urlParam', value: 'plan' }, oneOf: ['pro', 'anual'] }, { not: { value: { remembered: 'visitas' }, lessThan: 3 } }] }
]
```

`value` y lo que se compara pueden ser un valor fijo, una fuente o un dato recordado (`{ remembered: 'nombre' }`). Las comparaciones son `exists`, `equals`, `notEquals`, `contains`, `notContains`, `matches` (un patrón), `oneOf`, `greaterThan`, `lessThan`, `atLeast`, `atMost` y `near` con `tolerance`. Los textos se comparan sin mayúsculas ni tildes, y «S/ 1,250.50» se lee como número. `any` pide una, `all` todas y `not` invierte.

**Memoria.** `remember: [{ as, source… }]` guarda un dato cuando el evento se cumple, y `remembered` lo lee después, también desde otro evento.

- `scope` dice cuánto vive: `page` (hasta recargar), `session` (la pestaña) o `user` (el navegador, por defecto). Dentro de un flujo vale `flow`, por defecto: el dato es de ese recorrido.
- `expiresMs` lo hace vencer.
- `increment` cuenta en vez de guardar: `{ as: 'intentos', increment: 1 }`.
- `emit: false` hace que el evento no se envíe: sirve para recordar o limpiar.

**Limpieza.** `cleanup: { forget, reset, removeStorage }` corre cuando el evento se cumple.

- `forget` borra datos recordados: una lista de nombres, o `'all'`.
- `reset` cierra los recorridos abiertos de flujos: `'self'`, `'all'` o una lista de `id`.
- `removeStorage` quita datos que guardó el sitio: `[{ storageType, key }]`.

También va en un paso y en `otherwise`.

**Espera.** `delayMs` espera un tiempo fijo antes de evaluar y leer. `waitFor: { source…, timeoutMs }` espera hasta que un dato exista, y si no aparece el evento no sale.

**Frecuencia.** `frequency: { max, per }` limita cuántas veces cuenta, con `per` en `page`, `session` o `user`.

**Pasos.** `steps` encadena señales de cualquier tipo, y el evento sale cuando se cumple el último.

```js
{
  id: 'pago_confirmado', name: 'purchase', eventType: 'ecommerce',
  steps: [
    { trigger: 'click', selector: '[data-action="pay"]',
      remember: [{ as: 'monto', source: 'value', targetSelector: '#monto' }] },
    { trigger: 'storage-change',
      storageChangeConfig: { storageType: 'localStorage', key: 'user', path: 'balance', direction: 'increase' },
      when: [{ value: { source: 'storageChangeDelta' }, near: { remembered: 'monto' }, tolerance: 3 }] }
  ],
  within: 3600000,
  otherwise: { name: 'pago_sin_confirmar' },
  parameters: [{ key: 'value', source: 'storageChangeDelta', paramType: 'ecommerce' }]
}
```

- Cada paso lleva su `trigger` y lo que ese trigger necesita, y admite `when`, `remember`, `cleanup`, `delayMs` y `waitFor`.
- El recorrido sigue aunque cambie la página, y puede haber varios abiertos a la vez.
- Un paso avanza el recorrido más reciente que lo esté esperando y cumpla sus condiciones.
- `within` es el plazo desde el primer paso, en milisegundos. Sin él vale una hora.
- `otherwise: { name, parameters, cleanup }` envía otro evento cuando un recorrido vence sin terminar. Sin `parameters` lleva lo que recordó. Sale cuando la persona vuelve al sitio, no en el instante exacto.
- `when`, `frequency`, `remember` y `cleanup` del evento valen para el final.

**Variantes.** Para el mismo evento con otra forma según el contexto, registra dos con el mismo `name`, cada uno con su `when`: por ejemplo, según `viewportWidth`.

## Datos entre páginas

`storageConfigs: [{ storageType, key, parameterIds }]` guarda los parámetros con esas `key` para leerlos en otra página. `deleteStorageConfigs: [{ storageType, key, timing }]` los borra: `'init'` antes de leer los datos y `'after'` con la siguiente interacción. No guardes datos personales.
