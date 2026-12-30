/** La forma de lo que se envía y se recibe: clave y tipo, y el valor solo de los campos de resultado. */
import { describe, expect, it } from 'vitest';
import { cleanResultText, shapeOfExchange, templatePath } from '../src/browser/endpoint-shape.js';

const valuesOf = (fields: Array<{ key: string; value?: unknown }> = []) => Object.fromEntries(fields.filter((field) => field.value !== undefined).map((field) => [field.key, field.value]));

describe('forma de un intercambio', () => {
  it('de lo enviado nunca devuelve valores, ni de los campos que parecen de resultado', () => {
    const { sent } = shapeOfExchange({ status: 200, sent: { code: '123456', status: 'ok', message: 'hola', email: 'ana@ejemplo.com' }, received: {} });
    expect(sent).toEqual([
      { key: 'code', type: 'texto' },
      { key: 'status', type: 'texto' },
      { key: 'message', type: 'texto' },
      { key: 'email', type: 'texto' },
    ]);
  });

  it('de lo recibido da el valor solo de éxito, estado, código y mensaje de error', () => {
    const { received } = shapeOfExchange({
      status: 200,
      sent: {},
      received: {
        success: false,
        status: 'rejected',
        code: 'SIN_STOCK',
        message: 'No hay unidades disponibles.',
        orderId: 'A-99812',
        customer: { name: 'Ana Pérez', token: 'abc' },
        error: { code: 'E42', message: 'Cupo agotado' },
      },
    });
    expect(valuesOf(received)).toEqual({ success: false, status: 'rejected', code: 'SIN_STOCK', message: 'No hay unidades disponibles.', 'error.code': 'E42', 'error.message': 'Cupo agotado' });
    expect(received!.map((field) => field.key)).toContain('customer.name');
  });

  it('en un éxito no muestra mensajes ni códigos, que suelen traer nombres o cupones', () => {
    const { received } = shapeOfExchange({ status: 200, sent: {}, received: { success: true, message: 'Gracias, Ana', code: 'REGALO', voucher: 'X' } });
    expect(valuesOf(received)).toEqual({ success: true });
  });

  it('oculta correos, números, nombres, lo que la persona envió y los textos raros', () => {
    const text = cleanResultText('El usuario Ana Pérez (ana@ejemplo.com, DNI 45879632, +51 987 654 321) ya existe: juanp', ['juanp']);
    for (const secret of ['Ana', 'Pérez', 'ana@ejemplo.com', '45879632', '987', 'juanp']) expect(text).not.toContain(secret);
    expect(text).toContain('ya existe');
    expect(cleanResultText('María, tu tarjeta fue rechazada')).not.toContain('María');
    expect(cleanResultText('La clave "perro123" no es válida')).not.toContain('perro123');
    expect(cleanResultText('Sesión eyJhbGciOi.eyJzdWIi.abc vencida')).not.toContain('eyJ');
  });

  it('las claves y las rutas con identificadores no los muestran', () => {
    const { received } = shapeOfExchange({ status: 200, sent: {}, received: { 'ana@ejemplo.com': 1, '45879632': { ok: true } } });
    expect(JSON.stringify(received)).not.toMatch(/ana@|45879632/);
    expect(templatePath('/clientes/45879632/pedidos/9f1c2b7a4d3e8f60')).toBe('/clientes/:id/pedidos/:id');
    expect(templatePath('/u/ana%40ejemplo.com')).toBe('/u/:id');
    expect(templatePath('/api/v2/citas')).toBe('/api/v2/citas');
  });
});
