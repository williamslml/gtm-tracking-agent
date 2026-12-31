/** Trigger de un tag de evento: nunca Initialization, que puede adelantarse al SDK. Sin trigger, Page View. */
import { readFileSync } from 'node:fs';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../src/gtm/attribution.js', () => ({
  ensureAgentFolder: vi.fn().mockResolvedValue(undefined),
  recordAgentEntity: vi.fn().mockResolvedValue(undefined),
}));

import { ensureAgentFolder, recordAgentEntity } from '../src/gtm/attribution.js';
import { resolveEventTagFiringTrigger, isEventTagHtml, EVENT_TAG_TRIGGER_NAME } from '../src/gtm/event-tag-trigger.js';
import type { GtmClient } from '../src/gtm/client.js';

const property = { alias: 'demo', accountId: 'acc1', containerId: 'cont1' } as never;
const EVENT_HTML = '<script>\nwindow.tracker.registerEvent({ id: "x" });\n</script>';
/** El tag del SDK: buzón + carga del SDK, con la marca en la primera línea (ver mappers.ts). */
const SDK_INSTALL_HTML =
  '<!-- [Agent] SDK de Tracking (agent:tracking-sdk-install) - no editar a mano. -->\n' +
  '<script>!function(){window.trackerQueue=window.trackerQueue||[];window.tracker=window.tracker||{}}();</script>';

const INIT_TRIGGER = { triggerId: 'trg-init', name: 'Initialization - All Pages', type: 'INIT' };
const PAGE_VIEW_TRIGGER = { triggerId: 'trg-page', name: 'Page View - All Pages', type: 'PAGEVIEW' };
const DOM_READY_TRIGGER = { triggerId: 'trg-dom', name: 'DOM Ready - All Pages', type: 'domReady' };
const WINDOW_LOADED_TRIGGER = { triggerId: 'trg-load', name: 'Window Loaded - All Pages', type: 'windowLoaded' };
const CLICK_TRIGGER = { triggerId: 'trg-click', name: 'Click - Hero', type: 'click' };
const PAGE_VIEW_FILTERED = {
  triggerId: 'trg-page-filtered',
  name: 'Page View - solo /checkout',
  type: 'pageview',
  filter: [{ type: 'equals', parameter: [] }],
};

function fakeClient(overrides: Record<string, unknown> = {}) {
  return {
    listTriggers: vi.fn().mockResolvedValue([]),
    createTrigger: vi
      .fn()
      .mockResolvedValue({ triggerId: 'trg-page-new', name: EVENT_TAG_TRIGGER_NAME, type: 'PAGEVIEW' }),
    ...overrides,
  } as unknown as GtmClient & { listTriggers: ReturnType<typeof vi.fn>; createTrigger: ReturnType<typeof vi.fn> };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('isEventTagHtml', () => {
  it('detecta un tag de evento por el html', () => {
    expect(isEventTagHtml(EVENT_HTML)).toBe(true);
    expect(isEventTagHtml('<script src="https://sdk.example.com/tracking-sdk.js"></script>')).toBe(false);
    expect(isEventTagHtml('')).toBe(false);
    expect(isEventTagHtml(undefined)).toBe(false);
  });

  it('no confunde el tag del SDK con un tag de evento (contiene window.tracker por el buzón)', () => {
    expect(SDK_INSTALL_HTML).toContain('window.tracker');
    expect(isEventTagHtml(SDK_INSTALL_HTML)).toBe(false);
    // Instalado a mano con la guía del SDK: sin la marca del plugin.
    const guide = readFileSync(new URL('../../sdk/README.md', import.meta.url), 'utf8').match(
      /<script>[\s\S]*?<\/script>/
    )![0];
    expect(guide).toContain('window.tracker');
    expect(isEventTagHtml(guide)).toBe(false);
  });
});

describe('resolveEventTagFiringTrigger', () => {
  it('no toca nada si el tag no es de evento (ni consulta los triggers)', async () => {
    const client = fakeClient();
    const result = await resolveEventTagFiringTrigger(client, property, 'demo', 'ws1', SDK_INSTALL_HTML, ['trg-init']);
    expect(result).toEqual({ firingTriggerIds: ['trg-init'] });
    expect(client.listTriggers).not.toHaveBeenCalled();
  });

  it('respeta Page View elegido por el modelo (el trigger por defecto de un tag de evento)', async () => {
    const client = fakeClient({ listTriggers: vi.fn().mockResolvedValue([PAGE_VIEW_TRIGGER]) });
    const result = await resolveEventTagFiringTrigger(client, property, 'demo', 'ws1', EVENT_HTML, ['trg-page']);
    expect(result).toEqual({ firingTriggerIds: ['trg-page'] });
    expect(client.createTrigger).not.toHaveBeenCalled();
  });

  it('respeta DOM Ready elegido por el modelo', async () => {
    const client = fakeClient({ listTriggers: vi.fn().mockResolvedValue([DOM_READY_TRIGGER]) });
    const result = await resolveEventTagFiringTrigger(client, property, 'demo', 'ws1', EVENT_HTML, ['trg-dom']);
    expect(result).toEqual({ firingTriggerIds: ['trg-dom'] });
    expect(client.createTrigger).not.toHaveBeenCalled();
  });

  it('respeta un trigger de interacción elegido por el modelo (Click)', async () => {
    const client = fakeClient({ listTriggers: vi.fn().mockResolvedValue([INIT_TRIGGER, CLICK_TRIGGER]) });
    const result = await resolveEventTagFiringTrigger(client, property, 'demo', 'ws1', EVENT_HTML, ['trg-click']);
    expect(result).toEqual({ firingTriggerIds: ['trg-click'] });
    expect(client.createTrigger).not.toHaveBeenCalled();
  });

  it('respeta un Window Loaded elegido por el modelo', async () => {
    const client = fakeClient({ listTriggers: vi.fn().mockResolvedValue([WINDOW_LOADED_TRIGGER]) });
    const result = await resolveEventTagFiringTrigger(client, property, 'demo', 'ws1', EVENT_HTML, ['trg-load']);
    expect(result).toEqual({ firingTriggerIds: ['trg-load'] });
    expect(client.createTrigger).not.toHaveBeenCalled();
  });

  it('el casing del tipo no importa (la API devuelve pageview en minúsculas)', async () => {
    const client = fakeClient({
      listTriggers: vi.fn().mockResolvedValue([{ triggerId: 'trg-page', name: 'Page View', type: 'pageview' }]),
    });
    const result = await resolveEventTagFiringTrigger(client, property, 'demo', 'ws1', EVENT_HTML, ['trg-page']);
    expect(result).toEqual({ firingTriggerIds: ['trg-page'] });
  });

  it.each([
    ['el trigger de inicialización del contenedor', ['trg-init']],
    ['uno de inicialización junto a un Page View', ['trg-init', 'trg-page']],
    ['la inicialización integrada, que GTM no lista', ['2147479573']],
    ['la inicialización del consentimiento', ['2147479572']],
  ])('rechaza un tag de evento con %s', async (_case, ids) => {
    const client = fakeClient({ listTriggers: vi.fn().mockResolvedValue([INIT_TRIGGER, PAGE_VIEW_TRIGGER]) });
    await expect(resolveEventTagFiringTrigger(client, property, 'demo', 'ws1', EVENT_HTML, ids)).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    expect(client.createTrigger).not.toHaveBeenCalled();
  });

  it('rechaza también el que llama a tracker.registerEvent sin window', async () => {
    const client = fakeClient({ listTriggers: vi.fn().mockResolvedValue([INIT_TRIGGER]) });
    await expect(
      resolveEventTagFiringTrigger(
        client,
        property,
        'demo',
        'ws1',
        '<script>tracker.registerEvent({ name: "x" })</script>',
        ['trg-init']
      )
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('ignora un Page View con filtros (no es "All Pages") y crea el propio', async () => {
    const client = fakeClient({
      listTriggers: vi.fn().mockResolvedValue([INIT_TRIGGER, PAGE_VIEW_FILTERED]),
    });
    const result = await resolveEventTagFiringTrigger(client, property, 'demo', 'ws1', EVENT_HTML, undefined);
    expect(result.firingTriggerIds).toEqual(['trg-page-new']);
    expect(result.createdTriggerId).toBe('trg-page-new');
    expect(client.createTrigger).toHaveBeenCalledWith(property, 'ws1', {
      name: EVENT_TAG_TRIGGER_NAME,
      type: 'PAGEVIEW',
    });
    expect(ensureAgentFolder).toHaveBeenCalledWith(client, property, 'ws1', { triggerId: ['trg-page-new'] });
    expect(recordAgentEntity).toHaveBeenCalledWith('demo', 'trigger', 'trg-page-new');
  });

  it('crea el Page View cuando el tag de evento no tiene ningún trigger', async () => {
    const client = fakeClient();
    const result = await resolveEventTagFiringTrigger(client, property, 'demo', 'ws1', EVENT_HTML, undefined);
    expect(result.firingTriggerIds).toEqual(['trg-page-new']);
    expect(client.listTriggers).toHaveBeenCalledWith(property, 'ws1');
  });

  it('falla cerrado si GTM no devuelve triggerId al crear el Page View', async () => {
    const client = fakeClient({ createTrigger: vi.fn().mockResolvedValue({ name: EVENT_TAG_TRIGGER_NAME }) });
    await expect(
      resolveEventTagFiringTrigger(client, property, 'demo', 'ws1', EVENT_HTML, ['trg-init'])
    ).rejects.toThrow(/no confirmó el trigger/);
  });

  it('respeta el «All Pages» integrado, que GTM no lista', async () => {
    const client = fakeClient();
    const result = await resolveEventTagFiringTrigger(client, property, 'demo', 'ws1', EVENT_HTML, ['2147479553']);
    expect(result).toEqual({ firingTriggerIds: ['2147479553'] });
    expect(client.createTrigger).not.toHaveBeenCalled();
  });

  it('trata un id de trigger irresoluble como "no hay trigger válido" (crea el Page View)', async () => {
    const client = fakeClient({ listTriggers: vi.fn().mockResolvedValue([INIT_TRIGGER]) });
    const result = await resolveEventTagFiringTrigger(client, property, 'demo', 'ws1', EVENT_HTML, ['trg-fantasma']);
    expect(result.firingTriggerIds).toEqual(['trg-page-new']);
  });

  it('el trigger creado se llama "Page View - All Pages", sin prefijo', () => {
    expect(EVENT_TAG_TRIGGER_NAME).toBe('Page View - All Pages');
  });
});
