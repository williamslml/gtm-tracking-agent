import { describe, expect, it } from 'vitest';
import { capturedEventData } from './evidence';

describe('capturedEventData', () => {
  it('deja solo lo que envió el evento, sin lo interno de Tag Manager', () => {
    const pushes = [
      { event: 'gtm.js', 'gtm.start': 1, 'gtm.uniqueEventId': 3 },
      { event: 'tracker.ready', 'gtm.uniqueEventId': 16 },
      { event: 'gtm.linkClick', 'gtm.elementText': 'Tomar el examen', eventTimeout: 2000 },
      { event_data: null },
      { event: 'custom.track', event_name: 'button_click', event_data: { section: 'home' }, 'gtm.uniqueEventId': 19 },
    ];
    expect(capturedEventData(pushes)).toEqual([[['event_name', 'button_click'], ['section', 'home']]]);
  });

  it('muestra los parámetros directos de un evento sin event_data', () => {
    expect(capturedEventData([{ event: 'purchase', value: 149.99, 'gtm.uniqueEventId': 4 }])).toEqual([[['value', 149.99]]]);
  });
});
