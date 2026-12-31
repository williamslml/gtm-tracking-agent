/** Lo que se muestra de los pedidos de una sesión: sin valores del sitio y sin datos de nadie en los envíos. */
import { describe, expect, it } from 'vitest';
import { viewNetworkCall } from '../src/browser/network-view.js';

const view = (url: string, body?: string, method = 'POST') => viewNetworkCall({ url, method, body, timestamp: 1 });

describe('pedidos del sitio', () => {
  it('muestra método, origen, ruta con plantilla y la forma de lo enviado, sin valores', () => {
    const login = view(
      'https://usuario:clave@tienda.test/api/clientes/45879632/entrar?token=abc&email=ana@ejemplo.com',
      JSON.stringify({ user: 'ana', password: 'Perro123' })
    );
    expect(login).toEqual({
      method: 'POST',
      url: 'https://tienda.test/api/clientes/:id/entrar',
      timestamp: 1,
      sent: [
        { key: 'user', type: 'texto' },
        { key: 'password', type: 'texto' },
      ],
    });
  });

  it('también de un formulario, sin saber su tipo', () => {
    const sent = view('https://tienda.test/entrar', 'usuario=ana&clave=Perro123');
    expect(sent.sent).toEqual([
      { key: 'usuario', type: 'texto' },
      { key: 'clave', type: 'texto' },
    ]);
    expect(JSON.stringify(sent)).not.toContain('Perro123');
    expect(JSON.stringify(view('https://tienda.test/x', 'Perro123'))).not.toContain('Perro123');
  });

  it('no muestra el contenido de una dirección data:', () => {
    expect(view('data:text/plain,Perro123', undefined, 'GET').url).toBe('data:');
  });
});

describe('envíos a plataformas', () => {
  it('conserva el evento, los ids y los valores, y oculta datos personales y secretos', () => {
    const hit = view(
      'https://www.google-analytics.com/g/collect?v=2&tid=G-PRUEBA01&cid=123.456&dl=https%3A%2F%2Ftienda.test%2Falta%3Femail%3Dana%40ejemplo.com%26plan%3Dpro',
      'en=purchase&ep.transaction_id=T-100&epn.value=1999.9&ep.customer_phone_number=987654321&up.dni=45879632&ep.note=ana%40ejemplo.com\r\nen=refund&ep.user_password=Perro123'
    );
    const text = JSON.stringify(hit);
    for (const kept of [
      'tid=G-PRUEBA01',
      'cid=123.456',
      'plan=pro',
      'en=purchase',
      'ep.transaction_id=T-100',
      'epn.value=1999.9',
      'en=refund',
    ])
      expect(text).toContain(kept);
    for (const secret of ['ana@', 'ana%40', '987654321', '45879632', 'Perro123']) expect(text).not.toContain(secret);
  });

  it('limpia un cuerpo JSON y uno multipart', () => {
    const json = view(
      'https://analytics.tiktok.com/api/v2/pixel',
      JSON.stringify({
        event: 'ClickButton',
        context: { user: { phone_number: '+51 987 654 321', email: 'ana@ejemplo.com' } },
        properties: { value: 20 },
      })
    );
    expect(json.body).toContain('"event":"ClickButton"');
    expect(json.body).toContain('"value":20');
    expect(json.body).not.toMatch(/987|ana@/);
    const form = view(
      'https://www.facebook.com/tr/',
      '--x\r\nContent-Disposition: form-data; name="ev"\r\n\r\nLead\r\n--x\r\nContent-Disposition: form-data; name="ud[ph]"\r\n\r\n987654321\r\n--x--\r\n'
    );
    expect(form.body).toContain('Lead');
    expect(form.body).not.toContain('987654321');
  });

  it('no entrega el código del environment de la vista previa', () => {
    const script = view(
      'https://www.googletagmanager.com/gtm.js?id=GTM-XXXX&gtm_auth=abc123secreto&gtm_preview=env-3',
      undefined,
      'GET'
    );
    expect(script.url).toContain('id=GTM-XXXX');
    expect(script.url).not.toContain('abc123secreto');
  });

  it('separa los parámetros de Floodlight que van en la ruta', () => {
    const hit = view(
      'https://ad.doubleclick.net/activityi;src=123;type=ventas;u1=ana@ejemplo.com;ord=55?',
      undefined,
      'GET'
    );
    expect(hit.url).toContain('src=123;type=ventas');
    expect(hit.url).not.toContain('ana@');
  });
});
