/** La forma de lo que se envía y se recibe: clave y tipo, y el valor solo de los campos de resultado. */
import { describe, expect, it } from 'vitest';
import { cleanResultText, shapeOfExchange, templatePath } from '../src/browser/endpoint-shape.js';

const valuesOf = (fields: Array<{ key: string; value?: unknown }> = []) =>
  Object.fromEntries(fields.filter((field) => field.value !== undefined).map((field) => [field.key, field.value]));

describe('forma de un intercambio', () => {
  it('de lo enviado nunca devuelve valores, ni de los campos que parecen de resultado', () => {
    const { sent } = shapeOfExchange({
      status: 200,
      sent: { code: '123456', status: 'ok', message: 'hola', email: 'ana@ejemplo.com' },
      received: {},
    });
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
    expect(valuesOf(received)).toEqual({
      success: false,
      status: 'rejected',
      code: 'SIN_STOCK',
      message: 'No hay unidades disponibles.',
      'error.code': 'E42',
      'error.message': 'Cupo agotado',
    });
    expect(received!.map((field) => field.key)).toContain('customer.name');
  });

  it('en un éxito no muestra mensajes ni códigos, que suelen traer nombres o cupones', () => {
    const { received } = shapeOfExchange({
      status: 200,
      sent: {},
      received: { success: true, message: 'Gracias, Ana', code: 'REGALO', voucher: 'X' },
    });
    expect(valuesOf(received)).toEqual({ success: true });
  });

  it('oculta correos, números, nombres, lo que la persona envió y los textos raros', () => {
    const text = cleanResultText(
      'El usuario Ana Pérez (ana@ejemplo.com, DNI 45879632, +51 987 654 321) ya existe: juanp',
      ['juanp']
    );
    for (const secret of ['Ana', 'Pérez', 'ana@ejemplo.com', '45879632', '987', 'juanp'])
      expect(text).not.toContain(secret);
    expect(text).toContain('ya existe');
    expect(cleanResultText('María, tu tarjeta fue rechazada')).not.toContain('María');
    expect(cleanResultText('La clave "perro123" no es válida')).not.toContain('perro123');
    expect(cleanResultText('Sesión eyJhbGciOi.eyJzdWIi.abc vencida')).not.toContain('eyJ');
  });

  it('no entrega claves de acceso ni nombres de usuario como estado, código o mensaje', () => {
    // Armadas por partes para que ningún escáner las tome por reales.
    const keys = ['sk', 'ghp', 'xoxb', 'sk_live'].map((prefix) => `${prefix}_abc123def456ghi7`);
    for (const key of keys) {
      const { received } = shapeOfExchange({
        status: 400,
        sent: {},
        received: { status: key, error: { code: key, message: `Clave ${key} vencida` } },
      });
      expect(JSON.stringify(received)).not.toContain('abc123');
    }
    const { received } = shapeOfExchange({ status: 200, sent: {}, received: { status: 'juan.perez', code: 'ok' } });
    expect(JSON.stringify(received)).not.toContain('juan');
    expect(cleanResultText('No existe maria.gomez en el sistema.')).not.toContain('gomez');
    expect(cleanResultText('No hay stock.')).toBe('No hay stock.');
    expect(valuesOf(shapeOfExchange({ status: 200, sent: {}, received: { status: 'OUT_OF_STOCK' } }).received)).toEqual(
      { status: 'OUT_OF_STOCK' }
    );
  });

  it('las claves y las rutas con identificadores no los muestran', () => {
    const { received } = shapeOfExchange({
      status: 200,
      sent: {},
      received: { 'ana@ejemplo.com': 1, '45879632': { ok: true } },
    });
    expect(JSON.stringify(received)).not.toMatch(/ana@|45879632/);
    expect(templatePath('/clientes/45879632/pedidos/9f1c2b7a4d3e8f60')).toBe('/clientes/:id/pedidos/:id');
    expect(templatePath('/u/ana%40ejemplo.com')).toBe('/u/:id');
    expect(templatePath('/api/v2/citas')).toBe('/api/v2/citas');
    expect(templatePath('/tel/999-888-777')).toBe('/tel/:id');
    expect(templatePath('/u/ana%2540ejemplo.com/juan.perez')).toBe('/u/:id/:id');
    expect(templatePath('/ayuda/contacto.html')).toBe('/ayuda/contacto.html');
    // Una clave guardada en el navegador no es una ruta.
    expect(templatePath('app.settings')).toBe('app.settings');
  });
});
