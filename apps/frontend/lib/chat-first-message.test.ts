import { describe, it, expect } from 'vitest';
import {
  composeFirstMessage,
  isValidPageUrl,
  DESCRIPTION_CHIPS,
  INTERACTION_TYPE_OPTIONS,
  INTERACTION_TYPE_NOT_SURE,
} from './chat-first-message';

describe('isValidPageUrl', () => {
  it('acepta http:// y https:// con dominio real', () => {
    expect(isValidPageUrl('https://ejemplo.com/')).toBe(true);
    expect(isValidPageUrl('http://ejemplo.com/checkout')).toBe(true);
  });

  it('rechaza texto sin protocolo, aunque parezca un dominio', () => {
    expect(isValidPageUrl('ejemplo.com')).toBe(false);
    expect(isValidPageUrl('www.ejemplo.com')).toBe(false);
  });

  it('rechaza una descripción en palabras en vez de una URL', () => {
    expect(isValidPageUrl('la página de contacto')).toBe(false);
  });

  it('rechaza vacío o solo espacios', () => {
    expect(isValidPageUrl('')).toBe(false);
    expect(isValidPageUrl('   ')).toBe(false);
  });

  it('recorta espacios antes de validar', () => {
    expect(isValidPageUrl('  https://ejemplo.com/  ')).toBe(true);
  });
});

describe('composeFirstMessage', () => {
  it('compone descripción + página en prosa, sin evento ni parámetros', () => {
    expect(composeFirstMessage({ description: 'El botón Comprar cuando le hacen clic', pages: ['https://ejemplo.com/'] })).toBe(
      'El botón Comprar cuando le hacen clic. Está en https://ejemplo.com/.'
    );
  });

  it('agrega la oración del evento existente cuando se eligió uno', () => {
    const result = composeFirstMessage({
      description: 'El botón Comprar cuando le hacen clic',
      pages: ['https://ejemplo.com/'],
      existingEventName: 'purchase',
    });
    expect(result).toBe(
      'El botón Comprar cuando le hacen clic. Está en https://ejemplo.com/. Se registra con el evento existente "purchase".'
    );
  });

  it('agrega los datos a capturar cuando hay parámetros (lista en español)', () => {
    const result = composeFirstMessage({
      description: 'El botón Comprar cuando le hacen clic',
      pages: ['https://ejemplo.com/'],
      parameters: [{ name: 'precio' }, { name: 'nombre del producto' }],
    });
    expect(result).toBe(
      'El botón Comprar cuando le hacen clic. Está en https://ejemplo.com/. Envía precio y nombre del producto.'
    );
  });

  it('un parámetro con valor fijo se escribe en prosa (source: fixed en vez de extraerlo del DOM)', () => {
    const result = composeFirstMessage({
      description: 'El botón Comprar cuando le hacen clic',
      pages: ['https://ejemplo.com/'],
      parameters: [{ name: 'moneda', fixedValue: 'USD' }, { name: 'precio' }],
    });
    expect(result).toBe(
      'El botón Comprar cuando le hacen clic. Está en https://ejemplo.com/. Envía moneda con el valor fijo "USD" y precio.'
    );
  });

  it('un fixedValue vacío o solo espacios se trata como ausente', () => {
    const result = composeFirstMessage({
      description: 'El botón Comprar cuando le hacen clic',
      pages: ['https://ejemplo.com/'],
      parameters: [{ name: 'moneda', fixedValue: '   ' }],
    });
    expect(result).toBe('El botón Comprar cuando le hacen clic. Está en https://ejemplo.com/. Envía moneda.');
  });

  it('combina evento existente + parámetros en una sola oración', () => {
    const result = composeFirstMessage({
      description: 'El botón Comprar cuando le hacen clic',
      pages: ['https://ejemplo.com/'],
      existingEventName: 'purchase',
      parameters: [{ name: 'price' }],
    });
    expect(result).toBe(
      'El botón Comprar cuando le hacen clic. Está en https://ejemplo.com/. Se registra con el evento existente "purchase" y envía price.'
    );
  });

  it('un array de parámetros vacío no agrega la oración de datos (mismo tratamiento que undefined)', () => {
    const result = composeFirstMessage({ description: 'x', pages: ['y'], parameters: [] });
    expect(result).toBe('x. Está en y.');
  });

  it('recorta espacios de descripción y página', () => {
    const result = composeFirstMessage({ description: '  El botón Comprar  ', pages: ['  https://ejemplo.com/  '] });
    expect(result).toBe('El botón Comprar. Está en https://ejemplo.com/.');
  });

  it('no duplica el punto cuando la descripción ya termina en uno', () => {
    const result = composeFirstMessage({ description: 'El botón Comprar.', pages: ['https://ejemplo.com/'] });
    expect(result).toBe('El botón Comprar. Está en https://ejemplo.com/.');
  });

  it('con más de una página las une en prosa', () => {
    const result = composeFirstMessage({ description: 'x', pages: ['https://a.com/', 'https://b.com/checkout'] });
    expect(result).toBe('x. Está en https://a.com/ y en https://b.com/checkout.');
  });

  it('con tres o más páginas las une con comas y "y" final', () => {
    const result = composeFirstMessage({ description: 'x', pages: ['https://a.com/', 'https://b.com/', 'https://c.com/'] });
    expect(result).toBe('x. Está en https://a.com/, https://b.com/ y https://c.com/.');
  });

  it('repeatsAcrossPages agrega la frase ancla al final de la oración de ubicación', () => {
    const result = composeFirstMessage({ description: 'x', pages: ['y'], repeatsAcrossPages: true });
    expect(result).toBe('x. Está en y y se repite en varias páginas del mismo tipo.');
  });

  it('repeatsAcrossPages en false (o ausente) no agrega la frase', () => {
    expect(composeFirstMessage({ description: 'x', pages: ['y'], repeatsAcrossPages: false })).toBe('x. Está en y.');
    expect(composeFirstMessage({ description: 'x', pages: ['y'] })).toBe('x. Está en y.');
  });

  it('locationReference se integra a la oración de ubicación, sin repetir la preposición', () => {
    expect(composeFirstMessage({ description: 'x', pages: ['y'], locationReference: 'en el hero' })).toBe(
      'x. Está en el hero, en y.'
    );
    expect(composeFirstMessage({ description: 'x', pages: ['y'], locationReference: 'el hero' })).toBe(
      'x. Está en el hero, en y.'
    );
    expect(composeFirstMessage({ description: 'x', pages: ['y'], locationReference: 'al lado del menú' })).toBe(
      'x. Está al lado del menú, en y.'
    );
  });

  it('locationReference vacío o solo espacios no agrega nada', () => {
    expect(composeFirstMessage({ description: 'x', pages: ['y'], locationReference: '   ' })).toBe('x. Está en y.');
    expect(composeFirstMessage({ description: 'x', pages: ['y'] })).toBe('x. Está en y.');
  });
});

/**
 * Formato nuevo (2026-09-18): el mensaje se escribe en prosa y la naturalidad
 * sale de los datos estructurados del formulario, nunca de interpretar la
 * frase libre del usuario. Esta matriz congela el contrato completo.
 */
describe('composeFirstMessage — matriz de escenarios (prosa)', () => {
  const BASE = {
    pages: ['https://visa-magdalena.lovable.app/'],
    existingEventName: 'button_click',
    parameters: [{ name: 'section' }, { name: 'sub_section' }, { name: 'option' }],
    interactionType: 'Un clic',
    locationReference: 'En el hero de la página de inicio',
  };

  it('E1 — chip Botón intacto + todo lo demás: oración activa con el nombre real', () => {
    const result = composeFirstMessage({
      ...BASE,
      description: 'El botón Tomar el examen cuando le hacen clic',
      elementKind: 'boton',
    });
    expect(result).toBe(
      'En el hero de la página de inicio, el usuario hace clic en el botón "Tomar el examen". ' +
        'Está en https://visa-magdalena.lovable.app/. ' +
        'Se registra con el evento existente "button_click" y envía section, sub_section y option.'
    );
  });

  it('E1b — chip + interacción SIN ubicación: la oración arranca el mensaje en mayúscula', () => {
    const result = composeFirstMessage({
      description: 'El botón Tomar el examen cuando le hacen clic',
      pages: ['https://visa-magdalena.lovable.app/'],
      elementKind: 'boton',
      interactionType: 'Un clic',
    });
    expect(result).toBe(
      'El usuario hace clic en el botón "Tomar el examen". Está en https://visa-magdalena.lovable.app/.'
    );
  });

  it('E2 — descripción libre (chip editado): manda la frase del usuario, intacta', () => {
    const result = composeFirstMessage({
      ...BASE,
      description: 'El botón de compra y el de suscripción cuando los clickeo',
      elementKind: 'boton',
    });
    expect(result).toBe(
      'El botón de compra y el de suscripción cuando los clickeo. ' +
        'Está en el hero de la página de inicio, en https://visa-magdalena.lovable.app/. ' +
        'Se registra con el evento existente "button_click" y envía section, sub_section y option.'
    );
  });

  it('E3 — mínimos: sin evento, sin datos, sin ubicación ni interacción', () => {
    expect(composeFirstMessage({ description: 'El botón Comprar cuando le hacen clic', pages: ['https://ejemplo.com/'] })).toBe(
      'El botón Comprar cuando le hacen clic. Está en https://ejemplo.com/.'
    );
  });

  it('E4 — dos páginas, sin "se repite", con datos y sin evento', () => {
    const result = composeFirstMessage({
      description: 'El formulario de Contacto cuando lo envían',
      pages: ['https://sitio.com/contacto', 'https://sitio.com/soporte/contacto'],
      parameters: [{ name: 'form_name' }],
    });
    expect(result).toBe(
      'El formulario de Contacto cuando lo envían. ' +
        'Está en https://sitio.com/contacto y en https://sitio.com/soporte/contacto. Envía form_name.'
    );
  });

  it('E5 — una página con "se repite"', () => {
    const result = composeFirstMessage({
      description: 'El botón Comprar cuando le hacen clic',
      pages: ['https://sitio.com/producto/remera'],
      repeatsAcrossPages: true,
    });
    expect(result).toBe(
      'El botón Comprar cuando le hacen clic. ' +
        'Está en https://sitio.com/producto/remera y se repite en varias páginas del mismo tipo.'
    );
  });

  it('E8 — interacción "No estoy seguro" no arma oración activa (manda la frase del usuario)', () => {
    const result = composeFirstMessage({
      description: 'El modal Suscripción cuando aparece',
      pages: ['https://ejemplo.com/'],
      existingEventName: 'view_pricing',
      interactionType: INTERACTION_TYPE_NOT_SURE,
      elementKind: 'modal',
    });
    expect(result).toBe(
      'El modal Suscripción cuando aparece. Está en https://ejemplo.com/. ' +
        'Se registra con el evento existente "view_pricing".'
    );
  });

  it('E9 — sin destinos no cambia nada acá (la línea la agrega el formulario)', () => {
    expect(composeFirstMessage({ description: 'x', pages: ['https://a.com/'] })).toBe('x. Está en https://a.com/.');
  });
});

/**
 * Invariantes del contrato: los datos que el prompt del chat usa como fuente
 * de verdad (URLs, nombre del evento, parámetros) tienen que aparecer EXACTOS
 * en la salida — el compositor nunca los reformatea ni los normaliza.
 */
describe('composeFirstMessage — invariantes de tokens literales', () => {
  const input = {
    description: 'El botón Tomar el examen cuando le hacen clic',
    pages: ['https://visa-magdalena.lovable.app/', 'https://visa-magdalena.lovable.app/checkout/'],
    existingEventName: 'button_click',
    parameters: [{ name: 'sub_section' }, { name: 'option' }],
    interactionType: 'Un clic',
    locationReference: 'en el hero',
    repeatsAcrossPages: true,
    elementKind: 'boton',
  };
  const result = composeFirstMessage(input);

  it('I1 — cada URL aparece exacta (con barra final incluida)', () => {
    for (const url of input.pages) expect(result).toContain(url);
  });

  it('I2 — el nombre del evento aparece exacto', () => {
    expect(result).toContain('"button_click"');
  });

  it('I3 — cada nombre de parámetro aparece exacto', () => {
    for (const parameter of input.parameters) expect(result).toContain(parameter.name);
  });

  it('I4 — la frase del usuario aparece exacta cuando el chip no se pudo interpretar', () => {
    const freeText = 'El botón de compra y el de suscripción cuando los clickeo';
    expect(composeFirstMessage({ ...input, description: freeText, elementKind: 'boton' })).toContain(freeText);
  });

  it('I5 — con "se repite", la frase ancla aparece literal', () => {
    expect(result).toContain('se repite en varias páginas del mismo tipo');
  });
});

describe('constantes del formulario', () => {
  it('las 3 plantillas de descripción traen el marcador [nombre] para poder seleccionarlo', () => {
    expect(DESCRIPTION_CHIPS.length).toBeGreaterThanOrEqual(3);
    for (const chip of DESCRIPTION_CHIPS) {
      expect(chip.template).toContain('[nombre]');
    }
  });

  it('INTERACTION_TYPE_OPTIONS incluye "No estoy seguro" como última opción', () => {
    expect(INTERACTION_TYPE_OPTIONS[INTERACTION_TYPE_OPTIONS.length - 1]).toBe(INTERACTION_TYPE_NOT_SURE);
    expect(INTERACTION_TYPE_OPTIONS.length).toBeGreaterThanOrEqual(4);
  });
});
