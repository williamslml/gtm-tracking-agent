/** Eventos con o sin QA sobre el contenedor en memoria. */
import { testedFingerprint } from '../../src/catalog/config-fingerprint.js';
import { recordAgentEntity } from '../../src/gtm/attribution.js';
import { registerPendingItem, updatePendingItemQaResult } from '../../src/gtm/pending-items.js';
import type { QASpec } from '../../src/gtm/types.js';
import type { FakeContainer, Tag, Variable } from './fake-gtm.js';

export const ALIAS = 'sitio';

const contentOf = (container: FakeContainer) => {
  const { tag, trigger, variable } = container.workspace();
  return { tag, trigger, variable };
};
export const fingerprintOf = (container: FakeContainer, tagId: string) =>
  testedFingerprint(contentOf(container), tagId)!;

export const ga4Event = (name: string, parameters: Record<string, string> = {}): Tag => ({
  name: `GA4 ${name}`,
  type: 'gaawe',
  parameter: [
    { type: 'template', key: 'eventName', value: name },
    { type: 'template', key: 'measurementIdOverride', value: 'G-ABC1234' },
    ...(Object.keys(parameters).length > 0
      ? [
          {
            type: 'list',
            key: 'eventSettingsTable',
            list: Object.entries(parameters).map(([key, value]) => ({
              type: 'map',
              map: [
                { type: 'template', key: 'name', value: key },
                { type: 'template', key: 'value', value },
              ],
            })),
          },
        ]
      : []),
  ],
});

export const customEvent = (name: string) => ({
  name: `Evento ${name}`,
  type: 'customEvent',
  customEventFilter: [
    {
      type: 'equals',
      parameter: [
        { type: 'template', key: 'arg0', value: '{{_event}}' },
        { type: 'template', key: 'arg1', value: name },
      ],
    },
  ],
});

export const constant = (name: string, value: string): Variable => ({
  name,
  type: 'c',
  parameter: [{ type: 'template', key: 'value', value }],
});

export const specFor = (eventName: string): QASpec => ({
  baseUrl: 'https://sitio.test/',
  interactions: [{ type: 'click', selector: '#boton' }],
  expectedEvent: eventName,
  platformExpectations: [{ platform: 'ga4', event: eventName }],
});

/** Registra el resultado del QA de un tag tal como está ahora en el workspace. */
export async function passQa(container: FakeContainer, tagId: string, eventName = 'evento'): Promise<string> {
  const id = await registerItem(container, tagId, eventName);
  await updatePendingItemQaResult(id, 'approved', { passed: true }, fingerprintOf(container, tagId));
  return id;
}

export const registerItem = async (container: FakeContainer, tagId: string, eventName = 'evento') =>
  (
    await registerPendingItem(
      ALIAS,
      container.workspace().workspaceId,
      { entityType: 'tag', entityId: tagId, entityName: eventName },
      specFor(eventName)
    )
  ).id;

/** Tag gestionado con su trigger. `qa`: si ya pasó la prueba. */
export async function addEvent(
  container: FakeContainer,
  name: string,
  options: { qa?: boolean; parameters?: Record<string, string>; tag?: Partial<Tag> } = {}
): Promise<{ tagId: string; triggerId: string; itemId: string }> {
  const trigger = container.addTrigger(customEvent(name));
  const tag = container.addTag({
    ...ga4Event(name, options.parameters),
    firingTriggerId: [trigger.triggerId!],
    ...options.tag,
  });
  const tagId = tag.tagId!;
  await recordAgentEntity(ALIAS, 'tag', tagId);
  await recordAgentEntity(ALIAS, 'trigger', trigger.triggerId!);
  const itemId = options.qa ? await passQa(container, tagId, name) : await registerItem(container, tagId, name);
  return { tagId, triggerId: trigger.triggerId!, itemId };
}
