/** Qué se afecta al borrar, pausar o editar: usos directos, cadenas y bloqueo del borrado. */
import type { tagmanager_v2 } from 'googleapis';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/stape/gateway.js', async () => (await import('./helpers/fake-gtm.js')).gatewayMock());

import { eventNamesOf } from '../src/audit/rules.js';
import { affectedTags, checkImpact, dependentsOf } from '../src/audit/impact.js';
import { changeWatchlist } from '../src/ga4/watchlist.js';
import { getProperty } from '../src/gtm/client.js';
import { recordEventContract } from '../src/gtm/contracts.js';
import {
  gtm_adopt_entity,
  gtm_delete_tag,
  gtm_delete_trigger,
  gtm_delete_variable,
} from '../src/mcp/tools/gtm.tools.js';
import { fakeGtm, registerTestProperty, type FakeContainer } from './helpers/fake-gtm.js';

type Version = tagmanager_v2.Schema$ContainerVersion;
type Tag = tagmanager_v2.Schema$Tag;
type Trigger = tagmanager_v2.Schema$Trigger;

const t = (key: string, value: string) => ({ type: 'template', key, value });
const base = (tagId: string, id = 'G-AAAA1111'): Tag => ({
  tagId,
  name: `Base ${tagId}`,
  type: 'googtag',
  firingTriggerId: ['2147479553'],
  parameter: [t('tagId', id)],
});
const ga4 = (tagId: string, eventName: string, extra: Partial<Tag> = {}): Tag => ({
  tagId,
  name: `GA4 ${eventName}`,
  type: 'gaawe',
  firingTriggerId: ['10'],
  parameter: [t('eventName', eventName), t('measurementIdOverride', 'G-AAAA1111')],
  ...extra,
});
const equals = (variable: string, value: string) => ({
  type: 'equals',
  parameter: [t('arg0', `{{${variable}}}`), t('arg1', value)],
});
const uses = (version: Version, type: 'tag' | 'trigger' | 'variable', id: string) =>
  dependentsOf(version, { type, id }).map((item) => `${item.type} ${item.id}: ${item.use}`);

describe('quién lo usa', () => {
  it('el tag base sostiene a los eventos de su destino, salvo que haya otro igual', () => {
    const version = {
      tag: [
        base('1'),
        ga4('2', 'compra'),
        ga4('3', 'otro', { parameter: [t('eventName', 'otro'), t('measurementIdOverride', 'G-BBBB2222')] }),
      ],
    };
    expect(uses(version, 'tag', '1')).toEqual(['tag 2: necesita su tag base']);
    expect(uses({ tag: [...version.tag, base('4')] }, 'tag', '1')).toEqual([]);
    expect(uses(version, 'tag', '2')).toEqual([]);
  });

  it('una base en pausa o un evento en pausa no cuentan', () => {
    expect(uses({ tag: [{ ...base('1'), paused: true }, ga4('2', 'compra')] }, 'tag', '1')).toEqual([]);
    expect(uses({ tag: [base('1'), ga4('2', 'compra', { paused: true })] }, 'tag', '1')).toEqual([]);
  });

  it('los tags en secuencia cuentan aunque estén en pausa', () => {
    const version = {
      tag: [
        ga4('1', 'a'),
        ga4('2', 'b', { paused: true, setupTag: [{ tagName: 'GA4 a' }] }),
        ga4('3', 'c', { teardownTag: [{ tagName: 'GA4 a' }] }),
      ],
    };
    expect(uses(version, 'tag', '1')).toEqual(['tag 2: va en secuencia', 'tag 3: va en secuencia']);
  });

  it('un trigger se usa para activar, como excepción y dentro de un grupo', () => {
    const group: Trigger = {
      triggerId: '11',
      name: 'Grupo',
      type: 'triggerGroup',
      parameter: [{ type: 'list', key: 'triggerIds', list: [{ type: 'triggerReference', value: '10' }] }],
    };
    const version = {
      tag: [ga4('1', 'a'), ga4('2', 'b', { firingTriggerId: ['12'], blockingTriggerId: ['10'] })],
      trigger: [{ triggerId: '10', name: 'Clic' }, group],
    };
    expect(uses(version, 'trigger', '10')).toEqual([
      'tag 1: lo activa',
      'tag 2: es su excepción',
      'trigger 11: lo agrupa',
    ]);
  });

  it('una variable la leen tags, triggers y otras variables, y alcanza los tags de toda la cadena', () => {
    const version: Version = {
      tag: [ga4('1', 'a', { firingTriggerId: ['10'] }), ga4('2', 'b', { firingTriggerId: ['12'] })],
      trigger: [{ triggerId: '10', name: 'Con plan', filter: [equals('Plan limpio', 'pro')] }],
      variable: [
        { variableId: '20', name: 'Plan', type: 'v' },
        {
          variableId: '21',
          name: 'Plan limpio',
          type: 'jsm',
          parameter: [t('javascript', 'function(){return {{Plan}}}')],
        },
      ],
    };
    expect(uses(version, 'variable', '20')).toEqual(['variable 21: lee su valor']);
    expect(affectedTags(version, { type: 'variable', id: '20' }).map((tag) => tag.tagId)).toEqual(['1']);
  });

  it('dos variables que se leen entre sí no lo dejan dando vueltas', () => {
    const variable = [
      ['20', 'A', 'B'],
      ['21', 'B', 'A'],
    ].map(([variableId, name, other]) => ({
      variableId,
      name,
      type: 'jsm',
      parameter: [t('javascript', `{{${other}}}`)],
    }));
    expect(affectedTags({ variable, tag: [] }, { type: 'variable', id: '20' })).toEqual([]);
  });
});

it('una zona que lee la variable impide borrarla', () => {
  const version: Version = {
    variable: [{ variableId: '3', name: 'Pais', type: 'v' }],
    zone: [{ zoneId: '1', name: 'Tienda', boundary: { condition: [equals('Pais', 'pe')] } }],
  };
  expect(uses(version, 'variable', '3')).toEqual(['zone 1: decide cuándo carga']);
});

it('una zona que usa el trigger impide borrarlo', () => {
  const version: Version = {
    trigger: [{ triggerId: '5', name: 'Solo tienda' }],
    zone: [{ zoneId: '1', name: 'Tienda', boundary: { customEvaluationTriggerId: ['5'] } }],
  };
  expect(uses(version, 'trigger', '5')).toEqual(['zone 1: decide cuándo carga']);
  expect(affectedTags(version, { type: 'trigger', id: '5' })).toEqual([]);
});

it.each([
  ['equals', 'cotizar', true],
  ['matchRegex', '^(cotizar|comprar)$', true],
  ['matchRegex', '.*', false],
  ['matchRegex', '(', false],
  ['contains', 'cotiz', true],
  ['startsWith', 'comprar', false],
])('un trigger que espera el evento con %s «%s»', (type, expected, listens) => {
  const version: Version = {
    tag: [
      {
        tagId: '1',
        name: 'E',
        type: 'html',
        parameter: [t('html', "<script>window.tracker.registerEvent({ name: 'cotizar' })</script>")],
      },
      ga4('2', 'cotizar', { firingTriggerId: ['7'] }),
    ],
    trigger: [
      {
        triggerId: '7',
        type: 'customEvent',
        filter: [{ type, parameter: [t('arg0', '{{DLV - event_name}}'), t('arg1', expected)] }],
      },
    ],
  };
  expect(uses(version, 'tag', '1')).toEqual(listens ? ['tag 2: escucha su evento'] : []);
});

describe('un HTML que crea eventos', () => {
  const html = (tagId: string, code: string): Tag => ({
    tagId,
    name: `HTML ${tagId}`,
    type: 'html',
    firingTriggerId: ['2147479553'],
    parameter: [t('html', `<script>${code}</script>`)],
  });
  const listener = (triggerId: string, variable: string, name: string): Trigger => ({
    triggerId,
    type: 'customEvent',
    customEventFilter: [equals(variable, name)],
  });
  const push = "window.dataLayer = window.dataLayer || []; dataLayer.push({ event: 'lead_ok', plan: 'pro' });";

  it('sostiene a los tags que se activan con lo que empuja a la capa de datos, también por un grupo', () => {
    const version: Version = {
      tag: [
        html('1', push),
        ga4('2', 'lead', { firingTriggerId: ['7'] }),
        ga4('3', 'otro', { firingTriggerId: ['8'] }),
      ],
      trigger: [
        listener('7', '_event', 'lead_ok'),
        {
          triggerId: '8',
          type: 'triggerGroup',
          parameter: [{ type: 'list', key: 'triggerIds', list: [{ type: 'triggerReference', value: '7' }] }],
        },
        listener('9', '_event', 'lead'),
      ],
    };
    expect(uses(version, 'tag', '1')).toEqual(['tag 2: escucha su evento', 'tag 3: escucha su evento']);
    // Otro tag crea el mismo evento, o está en un comentario.
    expect(uses({ ...version, tag: [...version.tag!, html('4', push)] }, 'tag', '1')).toEqual([]);
    expect(uses({ ...version, tag: [html('1', `/* ${push} */`), version.tag![1]!] }, 'tag', '1')).toEqual([]);
  });

  it('cuenta todos los eventos del SDK que registra, también el que envía si vence', () => {
    const version: Version = {
      tag: [
        html(
          '1',
          "window.tracker.registerEvent({ name: 'abrir' }); window.tracker.registerEvent({ name: 'enviar', otherwise: { name: 'abandonar' } });"
        ),
        ga4('2', 'enviar', { firingTriggerId: ['7'] }),
        ga4('3', 'abandonar', { firingTriggerId: ['8'] }),
      ],
      trigger: [listener('7', 'DLV - event_name', 'enviar'), listener('8', 'DLV - event_name', 'abandonar')],
    };
    expect(uses(version, 'tag', '1')).toEqual(['tag 2: escucha su evento', 'tag 3: escucha su evento']);
  });
});

it('un tag del SDK mide todos los eventos que registra', () => {
  const code =
    "window.tracker.registerEvent({ name: 'abrir' }); window.tracker.registerEvent({ name: 'enviar', otherwise: { name: 'abandonar' } });";
  expect(eventNamesOf({ type: 'html', parameter: [t('html', `<script>${code}</script>`)] })).toEqual([
    'abrir',
    'enviar',
    'abandonar',
  ]);
});

describe('en el contenedor', () => {
  const ALIAS = 'sitio';
  let container: FakeContainer;
  let ws: string;
  beforeEach(async () => {
    fakeGtm.reset();
    container = await registerTestProperty(ALIAS);
    ws = container.workspace().workspaceId;
  });

  it('junta lo publicado, lo vigilado y la otra propiedad, sin escribir', async () => {
    await registerTestProperty('otro');
    const trigger = container.addTrigger({ name: 'Clic', type: 'click' });
    const { tagId: _, ...event } = ga4('x', 'compra', { firingTriggerId: [trigger.triggerId!] });
    const tag = container.addTag(event);
    container.publishWorkspace();
    changeWatchlist(await getProperty(ALIAS), [{ eventName: 'compra' }, { eventName: 'ajeno' }], []);
    await recordEventContract({
      eventName: 'compra',
      emitterProperty: ALIAS,
      receiverProperty: 'otro',
      parametersSchema: {},
      mechanism: 'dataLayer',
    });
    const before = fakeGtm.writes().length;
    expect(await checkImpact(ALIAS, ws, 'trigger', trigger.triggerId!)).toMatchObject({
      entity: { name: 'Clic', managed: false, live: true },
      usedBy: [{ type: 'tag', id: tag.tagId, use: 'lo activa' }],
      affectedTags: [{ id: tag.tagId, eventName: 'compra', paused: false, live: true }],
      watchedEvents: ['compra'],
      otherProperties: [{ eventName: 'compra', propertyAlias: 'otro' }],
      canDelete: false,
    });
    const together = [{ entityType: 'tag' as const, entityId: tag.tagId! }];
    expect((await checkImpact(ALIAS, ws, 'trigger', trigger.triggerId!, together)).canDelete).toBe(true);
    const other = [{ entityType: 'variable' as const, entityId: tag.tagId! }];
    expect((await checkImpact(ALIAS, ws, 'trigger', trigger.triggerId!, other)).canDelete).toBe(false);
    expect(fakeGtm.writes()).toHaveLength(before);
    await expect(checkImpact(ALIAS, ws, 'tag', '999')).rejects.toThrow(/No existe/);
  });

  it('no borra lo que otros necesitan, y sí cuando ya nadie lo usa', async () => {
    const trigger = container.addTrigger({ name: 'Excepción', type: 'click' });
    const variable = container.addVariable({ name: 'Plan', type: 'v' });
    container.addTrigger({ name: 'Con plan', type: 'click', filter: [equals('Plan', 'pro')] });
    const { tagId: _a, ...baseTag } = base('x');
    const main = container.addTag(baseTag);
    const { tagId: _b, ...event } = ga4('x', 'compra', { blockingTriggerId: [trigger.triggerId!] });
    const tag = container.addTag(event);
    for (const [type, id] of [
      ['trigger', trigger.triggerId],
      ['variable', variable.variableId],
      ['tag', main.tagId],
      ['tag', tag.tagId],
    ] as const)
      await gtm_adopt_entity(ALIAS, ws, type, id!);

    await expect(gtm_delete_trigger(ALIAS, ws, trigger.triggerId!)).rejects.toThrow(/GA4 compra.*excepción/);
    await expect(gtm_delete_variable(ALIAS, ws, variable.variableId!)).rejects.toThrow(/Con plan/);
    await expect(gtm_delete_tag(ALIAS, ws, main.tagId!)).rejects.toThrow(/necesita su tag base/);
    expect(container.workspace().tag).toHaveLength(2);

    await gtm_delete_tag(ALIAS, ws, tag.tagId!);
    await gtm_delete_trigger(ALIAS, ws, trigger.triggerId!);
    await gtm_delete_tag(ALIAS, ws, main.tagId!);
    expect(container.workspace().tag).toHaveLength(0);
  });

  it('el evento del SDK no se borra mientras una plataforma lo escuche', async () => {
    const listens = container.addTrigger({
      name: 'Escucha',
      type: 'customEvent',
      customEventFilter: [equals('_event', 'custom.track'), equals('DataLayer - event_name', 'cotizar')],
    });
    const origin = container.addTag({
      name: 'Evento',
      type: 'html',
      firingTriggerId: ['2147479553'],
      parameter: [t('html', "<script>window.tracker.registerEvent({ name: 'cotizar' })</script>")],
    });
    const { tagId: _, ...event } = ga4('x', 'cotizar', { firingTriggerId: [listens.triggerId!] });
    const platform = container.addTag(event);
    const impact = await checkImpact(ALIAS, ws, 'tag', origin.tagId!);
    expect(impact.notReviewed[0]).toMatch(/todavía no publicó/);
    expect(impact.usedBy).toEqual([expect.objectContaining({ id: platform.tagId, use: 'escucha su evento' })]);
  });
});

it('en un contenedor grande sigue la cadena sin comparar todos los tags entre sí', () => {
  const version: Version = {
    tag: [
      base('1'),
      ...Array.from({ length: 300 }, (_, i) =>
        ga4(String(i + 2), `evento_${i}`, {
          parameter: [t('eventName', `evento_${i}`), t('measurementIdOverride', '{{ID}}'), t('plan', '{{Plan}}')],
        })
      ),
    ],
    variable: [
      { variableId: '1', name: 'Plan', type: 'v' },
      { variableId: '2', name: 'ID', type: 'c', parameter: [t('value', 'G-AAAA1111')] },
      ...Array.from({ length: 200 }, (_, i) => ({ variableId: `${i + 3}`, name: `V${i}`, type: 'c' })),
    ],
  };
  expect(affectedTags(version, { type: 'variable', id: '1' })).toHaveLength(300);
  expect(uses(version, 'tag', '1')).toHaveLength(300);
}, 5_000);
