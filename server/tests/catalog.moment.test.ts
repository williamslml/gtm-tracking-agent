import { describe, expect, it } from 'vitest';
import { eventsInVersion } from '../src/catalog/query.js';
import { cleanRoute, momentOf, UNCONFIRMED, valuesText } from '../src/catalog/wording.js';

const sdkTag = (config: object) => ({
  tagId: '1',
  name: 'Evento de prueba',
  type: 'html',
  firingTriggerId: ['9'],
  parameter: [
    {
      type: 'template',
      key: 'html',
      value: `<script>window.tracker.registerEvent(${JSON.stringify(config)});</script>`,
    },
  ],
});
const version = (config: object) => ({
  tag: [sdkTag(config)],
  trigger: [{ triggerId: '9', name: 'Todas las páginas', type: 'pageview' }],
});
const moment = (config: object) => momentOf(eventsInVersion('sitio', version(config), new Set(['1']))[0]!);

describe('lo que se escribe en el catálogo compartido', () => {
  it.each([
    ['/usuario/ana%40example.com/perfil', '/usuario/:id/perfil'],
    ['/dni/45678901A', '/dni/:id'],
    ['/tel/+51999888777', '/tel/:id'],
    ['/reset/abcDEF123456xyz', '/reset/:id'],
    ['https://s.test/a;jsessionid=ABC12345DEF/b?x=1#y', '/a/b'],
    ['/a%3Fcorreo%3Dana%40example.com', '/a'],
    ['/blog/caf%C3%A9-del-mes', '/blog/café-del-mes'],
    ['/contacto', '/contacto'],
    ['/', '/'],
  ])('la ruta %s queda como %s', (route, clean) => expect(cleanRoute(route)).toBe(clean));

  const values = (name: string, value: string) => valuesText(name, { values: [value], coverage: 'all' });
  it('un valor de ejemplo no lleva correos, credenciales ni identificadores', () => {
    expect(values('enlace', 'https://x.test/p?email=ana%40example.com')).toBe('https://x.test/p');
    expect(values('enlace', 'https://x.test/dni/45678901?plan=oro')).toBe('https://x.test/dni/:id?plan=oro');
    expect(values('enlace', 'https://ana:clave@x.test/p')).toBe('https://x.test/p');
    expect(values('page_path', '/gracias?dni=45678901')).toBe('/gracias');
    expect(values('page_path', '/dni/45678901?plan=oro')).toBe('/dni/:id?plan=oro');
    expect(values('page_path', '/planes/oro')).toBe('/planes/oro');
    expect(values('dato', 'ana%40example.com')).toBe(UNCONFIRMED);
    expect(values('plan', 'oro')).toBe('oro');
    expect(values('descuento', '10%')).toBe('10%');
  });
});

describe('cuándo se activa un tag', () => {
  const custom = (triggerId: string, value: string) => ({
    triggerId,
    name: value,
    type: 'customEvent',
    customEventFilter: [
      {
        type: 'equals',
        parameter: [
          { key: 'arg0', value: '{{_event}}' },
          { key: 'arg1', value },
        ],
      },
    ],
  });
  const when = (firingTriggerId: string[]) =>
    momentOf(
      eventsInVersion(
        'sitio',
        {
          tag: [{ tagId: '1', name: 'x', type: 'gaawe', firingTriggerId }],
          trigger: [custom('1', 'uno'), custom('2', 'dos')],
        },
        new Set(['1'])
      )[0]!
    );

  it('entiende los triggers que GTM trae de fábrica', () => {
    expect(when(['2147479553'])).toBe('Al cargar la página');
    expect(when(['2147479573'])).toBe('Al empezar la página');
    expect(when([])).toBe('Sin un momento definido');
  });

  it('con varios triggers los dice todos', () => {
    expect(when(['1', '2'])).toBe('Cuando el sitio avisa «uno»; o cuando el sitio avisa «dos»');
  });
});

describe('cuándo se activa un evento del SDK', () => {
  it('dice la acción de su configuración y no el trigger que lo registra', () => {
    expect(moment({ name: 'a', trigger: 'click', selector: '#b' })).toBe('Al hacer clic');
    expect(moment({ name: 'a', trigger: 'form-submit', selector: 'form' })).toBe('Al enviar un formulario');
    expect(moment({ name: 'a', trigger: 'text-change', selector: 'p' })).toBe('Al detectar cambio de texto');
  });

  it('usa el trigger de GTM si la configuración no lo dice', () => {
    expect(moment({ name: 'a' })).toBe('Al cargar la página');
  });
});
