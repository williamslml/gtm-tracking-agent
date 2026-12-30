/** Un dato personal escrito tal cual en la configuración de un tag, sin confundirlo con ids, rutas o precios. */
import { describe, expect, it } from 'vitest';
import { fixedPersonalData, isPersonalName } from '../src/gtm/personal-data.js';
import { ga4Event } from './helpers/release.js';

const html = (code: string) => ({
  type: 'html',
  parameter: [{ type: 'template', key: 'html', value: `<script>${code}</script>` }],
});
const sdk = (key: string, value: unknown) =>
  html(
    `window.tracker.registerEvent(${JSON.stringify({ name: 'x', parameters: [{ key, source: 'fixed', value }] })});`
  );

describe('fixedPersonalData', () => {
  it.each([
    ['email', 'ana@example.com'],
    ['contacto', 'ana.perez@correo.com.pe'],
    ['phone', '+51 999 888 777'],
    ['user_phone', '999888777'],
    ['dni', 45678912],
    ['first_name', 'Ana'],
    ['apellido', 'Pérez'],
    ['direccion', 'Av. Los Olivos 123'],
    ['customer_phone_number', '999888777'],
    ['billingPhone', '999 888 777'],
    ['numero_documento', '45678912'],
    ['dni_titular', '45678912'],
    ['telefono_contacto', '999888777'],
    ['shipping_address', 'Av. Los Olivos 123'],
    ['nombre_cliente_completo', 'Ana Pérez'],
    ['surname', 'Pérez'],
    ['family_name', 'Pérez'],
    ['zip_code', '15074'],
    ['postcode', 'SW1A 1AA2'],
    ['mobile', '999888777'],
    ['iban', 'ES9121000418450200051332'],
    ['address1', 'Av. Los Olivos 123'],
    ['dob', '1990-01-31'],
    ['cualquiera', 'ana%40example.com'],
    ['ruta', '/perfil/ana%2540example.com'],
    ['contacto', 'josé@example.com'],
    ['contacto', Buffer.from('ana@example.com').toString('base64')],
  ])('lo encuentra en un evento del SDK: %s', (key, value) => {
    expect(fixedPersonalData(sdk(key, value))).toEqual([key]);
  });

  it.each([
    ['dato', '+51 999 888 777', true],
    ['x', '4111 1111 1111 1111', true],
    ['x', '4111111111111111', true],
    ['x', '378282246310005', true],
    ['dato', '45678901A', true],
    ['dato', 'X1234567L', true],
    ['dato', '999888777', false],
    ['x', '4111 1111 1111 1112', false],
    // Una hora en milisegundos y un código de barras que cumplen la suma.
    ['momento', '1767052800003', false],
    ['x', '7750182000003', false],
    ['pixelId', '4111111111111111', false],
    ['sku', '45678901A', false],
    ['variant', '45678901A', false],
    ['coupon', '45678901A', false],
    ['x', '+1', false],
    ['x', '1499.90', false],
  ])('con un nombre neutro, lo reconoce por la forma: %s = %s → %s', (key, value, expected) => {
    expect(fixedPersonalData(sdk(key, value))).toEqual(expected ? [key] : []);
  });

  it('lo encuentra en cada evento de un mismo tag', () => {
    const tag = html(
      "window.tracker.registerEvent({ name: 'a' }); window.tracker.registerEvent({ name: 'b', parameters: [{ key: 'email', source: 'fixed', value: 'ana@example.com' }] });"
    );
    expect(fixedPersonalData(tag)).toEqual(['email']);
  });

  it('lo encuentra en los parámetros de un tag de GA4 y de un píxel', () => {
    expect(fixedPersonalData(ga4Event('x', { email: 'ana@example.com', phone: '999888777' }))).toEqual([
      'email',
      'phone',
    ]);
    expect(
      fixedPersonalData({
        type: 'cvt_1',
        parameter: [{ type: 'template', key: 'advancedEmail', value: 'ana@example.com' }],
      })
    ).toEqual(['advancedEmail']);
  });

  it.each([
    ['item_id', '987654321'],
    ['transaction_id', 'T-20261229-001'],
    ['value', '1999.90'],
    ['page', '/cuenta/perfil'],
    ['email', '{{DLV - user_email}}'],
    ['phone', '{{Teléfono}}'],
    ['documento', 'DNI'],
    ['direccion', 'arriba'],
    ['nombre', 'Plan Premium'],
    ['item_name', 'Silla 3000'],
    ['image', '/img/logo@2x.png'],
    ['phone_id', '987654321'],
    ['documento_tipo', '123456'],
    ['address_id', 'ADDR-000123'],
    ['phone_price', '1999999'],
    ['direccion_url', '/sedes/lima/123'],
    ['direccion', '/tienda/12'],
    ['app_movil_version', '20261229'],
    ['phone', 'a'.repeat(40) + '123456789012345678901234'],
    ['name', 'Plan Premium'],
    ['mobile', 'true'],
    ['zip', 'catalogo.zip'],
    ['tarjeta', 'Visa 1234'],
  ])('no confunde %s = %s', (key, value) => {
    expect(fixedPersonalData(sdk(key, value))).toEqual([]);
    expect(fixedPersonalData(ga4Event('x', { [key]: value }))).toEqual([]);
  });

  it.each([
    'email',
    'user_email',
    'customer.phone_number',
    'billingEmail',
    'numero_documento',
    'firstName',
    'apellido_paterno',
    'fecha_nacimiento',
    'nombre',
    'nombre_cliente',
    'movil',
    'ip_address',
    'surname',
    'sur_name',
    'familyName',
    'given_name',
    'zip',
    'zipcode',
    'zip_code',
    'postal_code',
    'postcode',
    'codigo_postal',
    'telephone',
    'mobile',
    'mobile_number',
    'cellphone',
    'ssn',
    'nif',
    'nie',
    'nit',
    'ruc',
    'cuit',
    'iban',
    'card_number',
    'tarjeta',
    'dob',
    'address1',
    'street',
    'calle',
    'domicilio',
    'name',
    'user_name',
    'username',
    'whatsapp',
    'whatsapp_number',
    'document_number',
    'latitude',
    'gender',
    'EMAILADDRESS',
  ])('por su nombre, %s es un dato personal', (name) => {
    expect(isPersonalName(name)).toBe(true);
  });

  it.each([
    'item_name',
    'nombre_producto',
    'form_name',
    'page_path',
    'email_status',
    'user_id',
    'transaction_id',
    'precio',
    'tipo_documento',
    'app_movil',
    'document_title',
    'canal',
    'tel_click',
    'email_click',
    'click_email',
    'documento_descargado',
    'menu_phone',
    'correo_enviado',
    'mobile_app',
    'tarjeta_regalo',
    'zip_file',
    'event_name',
    'company',
    'nitro',
  ])('por su nombre, %s no lo es', (name) => {
    expect(isPersonalName(name)).toBe(false);
  });

  it('no mira lo que no es un valor fijo', () => {
    expect(
      fixedPersonalData(
        html(
          "window.tracker.registerEvent({ name: 'x', selector: 'a[href=\"mailto:ventas@example.com\"]', parameters: [{ key: 'email', source: 'value', targetSelector: '#email' }] });"
        )
      )
    ).toEqual([]);
  });
});
