/** Código que GTM no revisa al compilar: se dice al revisar los cambios. */
import { expect, it } from 'vitest';
import { notCompiled } from '../src/approval/not-compiled.js';

const html = (name: string, extra: object = {}) => ({
  name,
  type: 'html',
  parameter: [{ key: 'html', value: '<script>(</script>' }],
  ...extra,
});
const js = (name: string) => ({ name, type: 'jsm', parameter: [{ key: 'javascript', value: 'function(){(' }] });

it('avisa de los tags HTML y las variables de JavaScript que ningún tag con trigger usa', () => {
  expect(
    notCompiled({
      tags: [
        html('Suelto', { parameter: [{ key: 'html', value: '{{Solo del suelto}}' }] }),
        html('Antes'),
        html('Con trigger', {
          firingTriggerId: ['1'],
          setupTag: [{ tagName: 'Antes' }],
          parameter: [{ key: 'html', value: '{{En uso}}' }],
        }),
      ],
      triggers: [{ triggerId: '1' }],
      variables: [js('En uso'), js('Solo del suelto'), js('Sin uso')],
    })
  ).toEqual({ tags: ['Suelto'], variables: ['Solo del suelto', 'Sin uso'] });
});
