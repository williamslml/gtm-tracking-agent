import { expect, it } from 'vitest';
import { routesInVersion } from '../src/browser/route-sources.js';

const condition = (type: string, arg0: string, arg1: string) => ({
  type,
  parameter: [
    { key: 'arg0', value: arg0 },
    { key: 'arg1', value: arg1 },
  ],
});

it('toma las rutas de las condiciones y tablas sobre la dirección de la página, no otros textos', () => {
  const routes = routesInVersion({
    trigger: [
      {
        filter: [
          condition('equals', '{{Page Path}}', '/turnos'),
          condition('contains', '{{Page URL}}', 'https://sitio.com/pago'),
          condition('equals', '{{Click Text}}', '/no'),
        ],
      },
      { customEventFilter: [condition('matchRegex', '{{Page Path}}', '/a.*')] },
    ],
    variable: [
      {
        parameter: [
          { key: 'input', value: '{{Page Path}}' },
          {
            key: 'map',
            list: [
              {
                map: [
                  { key: 'key', value: '/planes' },
                  { key: 'value', value: 'x' },
                ],
              },
            ],
          },
        ],
      },
    ],
  });
  expect(routes).toEqual(['/turnos', 'https://sitio.com/pago', '/planes']);
});
