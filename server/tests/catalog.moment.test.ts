import { describe, expect, it } from 'vitest';
import { eventsInVersion } from '../src/catalog/query.js';
import { momentOf } from '../src/catalog/wording.js';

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
