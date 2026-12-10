/**
 * Los 3 pasos de
 * reconciliación del catálogo tras un rollback. Usa la DB real en memoria
 * (agent_managed_entities, published_events_catalog) y un GtmClient falso.
 */
import { describe, it, expect, vi } from 'vitest';
import { eq, and } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { publishedEventsCatalog } from '../src/db/schema.js';
import { recordAgentEntity } from '../src/gtm/attribution.js';
import { registerPendingItem, updatePendingItemQaResult } from '../src/gtm/pending-items.js';
import { reconcileAfterPublish, reconcileAfterRollback } from '../src/catalog/reconcile.js';
import { updateCatalogParameterDescription } from '../src/catalog/update-parameter-description.js';
import { TRACKING_SDK_TAG_NAME } from '../src/gtm/tracking-sdk-install.js';
import type { GtmClient, GtmPropertyRecord } from '../src/gtm/client.js';

const property: GtmPropertyRecord = {
  alias: `catalog-test-${Math.random()}`,
  accountId: 'acc1',
  containerId: 'cont1',
  credentialsRef: 'ref',
  activeWorkspaceId: 'ws1',
  qaEnvironmentId: null,
  organizationId: null,
  containerPublicId: null,
  baseUrl: null,
  description: null,
  trackingSdkTagId: null,
  sdkOrigin: null,
  taggingStyles: ['sdk'],
};

function fakeClient(versions: Record<string, unknown>): GtmClient {
  return {
    getVersion: vi.fn(async (_p: unknown, versionId: string) => versions[versionId]),
  } as unknown as GtmClient;
}

async function liveRowsFor(propertyAlias: string) {
  return db
    .select()
    .from(publishedEventsCatalog)
    .where(and(eq(publishedEventsCatalog.propertyAlias, propertyAlias), eq(publishedEventsCatalog.status, 'active')));
}

describe('reconcileAfterPublish', () => {
  it('inserta una fila live por cada tag gestionado por el agente presente en la versión', async () => {
    await recordAgentEntity(property.alias, 'tag', 'tag1');
    const client = fakeClient({
      v1: {
        containerVersionId: 'v1',
        tag: [
          {
            tagId: 'tag1',
            name: '[Agent] GA4 - generate_lead',
            type: 'gaawe',
            firingTriggerId: ['trig1'],
            parameter: [],
          },
        ],
        trigger: [{ triggerId: 'trig1', name: '[Agent] Click CTA', type: 'CLICK' }],
      },
    });

    await reconcileAfterPublish(client, property, 'v1', 'maria@ejemplo.com');

    const rows = await liveRowsFor(property.alias);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      tagName: 'GA4 - generate_lead',
      triggerName: 'Click CTA',
      triggerCondition: 'CLICK',
      containerVersionId: 'v1',
      approvedBy: 'maria@ejemplo.com',
      status: 'active',
    });
    expect(rows[0].qaEvidenceUrl).toBeNull();
  });

  it('cataloga una etiqueta nativa de GA4 con el nombre de evento de sus parámetros y la condición completa del activador', async () => {
    const nativeProperty = { ...property, alias: `${property.alias}-native`, taggingStyles: ['native' as const] };
    await recordAgentEntity(nativeProperty.alias, 'tag', 'tag-native');
    const enableWhen = [{ type: 'matchRegex', parameter: [{ type: 'template', key: 'arg0', value: '{{Page URL}}' }] }];
    const fireOn = [{ type: 'equals', parameter: [{ type: 'template', key: 'arg0', value: '{{Form ID}}' }] }];
    const client = fakeClient({
      v1: {
        containerVersionId: 'v1',
        tag: [
          {
            tagId: 'tag-native',
            name: '[Agent] GA4 - Custom - formulario_contacto',
            type: 'gaawe',
            firingTriggerId: ['trig-form'],
            parameter: [
              { type: 'template', key: 'eventName', value: 'generate_lead' },
              {
                type: 'list',
                key: 'eventParameters',
                list: [
                  {
                    type: 'map',
                    map: [
                      { type: 'template', key: 'name', value: 'form_id' },
                      { type: 'template', key: 'value', value: '{{Form ID}}' },
                    ],
                  },
                ],
              },
            ],
          },
        ],
        trigger: [
          { triggerId: 'trig-form', name: '[Agent] Envío contacto', type: 'formSubmission', filter: fireOn, autoEventFilter: enableWhen },
        ],
      },
    });

    await reconcileAfterPublish(client, nativeProperty, 'v1', 'maria@ejemplo.com');

    const [row] = await liveRowsFor(nativeProperty.alias);
    expect(row).toMatchObject({
      eventName: 'generate_lead',
      tagName: 'GA4 - Custom - formulario_contacto',
      triggerType: 'formSubmission',
      status: 'active',
    });
    expect(JSON.parse(row.triggerConditionDetail ?? 'null')).toEqual({ filter: fireOn, autoEventFilter: enableWhen });
    expect(row.parameters).toContainEqual({ name: 'form_id', source: 'Form ID', type: 'string' });
  });

  // Pedido explícito del usuario (2026-09-14): "el SDK no debe aparecer en
  // catálogo, ni pendiente, ni monitoreo, ni chat, ni aprobación" — es
  // infraestructura, nunca un evento. Aunque está registrado como entidad
  // gestionada por el agente (para la carpeta [Agent] en GTM, ver
  // ensureAgentFolder en tracking-sdk-install.ts), nunca debe generar una
  // fila de catálogo (y por lo tanto nunca llega a Monitoreo GA4, cuyo set
  // de eventos sale del catálogo).
  it('nunca cataloga el tag del SDK de tracking, aunque esté gestionado por el agente y publicado', async () => {
    const sdkProperty = { ...property, alias: `${property.alias}-sdk` };
    await recordAgentEntity(sdkProperty.alias, 'tag', 'tag-sdk');
    const client = fakeClient({
      v1: {
        containerVersionId: 'v1',
        tag: [{ tagId: 'tag-sdk', name: TRACKING_SDK_TAG_NAME, type: 'html', firingTriggerId: ['trig-init'] }],
        trigger: [{ triggerId: 'trig-init', name: 'Initialization - All Pages', type: 'INIT' }],
      },
    });

    await reconcileAfterPublish(client, sdkProperty, 'v1', 'maria@ejemplo.com');

    expect(await liveRowsFor(sdkProperty.alias)).toHaveLength(0);
  });

  it("enlaza qaEvidenceUrl al pending_item APROBADO más reciente de esa entidad, o null si nunca se aprobó uno (regla 'solo pasan los aprobados')", async () => {
    const withEvidence = { ...property, alias: `${property.alias}-evidencia` };
    await recordAgentEntity(withEvidence.alias, 'tag', 'tagE');
    const { id: pendingItemId } = await registerPendingItem(
      withEvidence.alias,
      'ws1',
      { entityType: 'tag', entityId: 'tagE', entityName: '[Agent] GA4 - con_evidencia' },
      { baseUrl: 'https://ejemplo.com', interactions: [], expectedEvent: 'con_evidencia' }
    );
    await updatePendingItemQaResult(pendingItemId, 'approved', {
      passed: true,
      expectedEvent: 'con_evidencia',
      observedDataLayer: [{ event: 'con_evidencia' }],
    });
    const client = fakeClient({
      v1: {
        containerVersionId: 'v1',
        tag: [{ tagId: 'tagE', name: '[Agent] GA4 - con_evidencia', type: 'gaawe' }],
        trigger: [],
      },
    });

    await reconcileAfterPublish(client, withEvidence, 'v1', 'maria@ejemplo.com');

    const rows = await liveRowsFor(withEvidence.alias);
    expect(rows[0].qaEvidenceUrl).toBe(`/api/pending-items/${pendingItemId}/qa-result`);
  });

  it("un Qa 'in_review' (o 'pending') de esa entidad NO enlaza evidencia — el catálogo no muestra lo que no está aprobado", async () => {
    const reviewProperty = { ...property, alias: `${property.alias}-revision` };
    await recordAgentEntity(reviewProperty.alias, 'tag', 'tagR');
    const { id: inReviewItemId } = await registerPendingItem(
      reviewProperty.alias,
      'ws1',
      { entityType: 'tag', entityId: 'tagR', entityName: '[Agent] GA4 - en_revision' },
      { baseUrl: 'https://ejemplo.com', interactions: [], expectedEvent: 'en_revision' }
    );
    await updatePendingItemQaResult(inReviewItemId, 'in_review', {
      passed: false,
      expectedEvent: 'en_revision',
      reason: 'Un parámetro llegó vacío.',
      observedDataLayer: [{ event: 'en_revision' }],
    });
    const client = fakeClient({
      v1: {
        containerVersionId: 'v1',
        tag: [{ tagId: 'tagR', name: '[Agent] GA4 - en_revision', type: 'gaawe' }],
        trigger: [],
      },
    });

    await reconcileAfterPublish(client, reviewProperty, 'v1', 'maria@ejemplo.com');

    const rows = await liveRowsFor(reviewProperty.alias);
    expect(rows[0].status).toBe('active');
    expect(rows[0].qaEvidenceUrl).toBeNull();
  });

  it('un tag pausado en la versión no se cataloga como activo — queda fuera del catálogo hasta aprobar (espejo de src/approval/publish-split.ts)', async () => {
    const pausedProperty = { ...property, alias: `${property.alias}-paused` };
    await recordAgentEntity(pausedProperty.alias, 'tag', 'tagP');
    const client = fakeClient({
      v1: {
        containerVersionId: 'v1',
        tag: [{ tagId: 'tagP', name: '[Agent] GA4 - bloqueado', type: 'gaawe', paused: true }],
        trigger: [],
      },
    });

    await reconcileAfterPublish(client, pausedProperty, 'v1', 'maria@ejemplo.com');

    expect(await liveRowsFor(pausedProperty.alias)).toHaveLength(0);
  });

  it("una fila 'active' cuyo tag queda pausado en una nueva versión pasa a 'rolled_back' (solo no se borra: trazabilidad)", async () => {
    const pauseTransition = { ...property, alias: `${property.alias}-transicion` };
    await recordAgentEntity(pauseTransition.alias, 'tag', 'tagT');
    const client = fakeClient({
      v1: {
        containerVersionId: 'v1',
        tag: [{ tagId: 'tagT', name: '[Agent] GA4 - cortado', type: 'gaawe' }],
        trigger: [],
      },
      v2: {
        containerVersionId: 'v2',
        tag: [{ tagId: 'tagT', name: '[Agent] GA4 - cortado', type: 'gaawe', paused: true }],
        trigger: [],
      },
    });

    await reconcileAfterPublish(client, pauseTransition, 'v1', 'maria@ejemplo.com');
    expect((await liveRowsFor(pauseTransition.alias))[0].status).toBe('active');

    await reconcileAfterPublish(client, pauseTransition, 'v2', 'maria@ejemplo.com');

    const [row] = await db
      .select()
      .from(publishedEventsCatalog)
      .where(eq(publishedEventsCatalog.propertyAlias, pauseTransition.alias));
    expect(row.status).toBe('rolled_back');
  });

  it('ignora tags que no están gestionados por el agente', async () => {
    const otherProperty = { ...property, alias: `${property.alias}-b` };
    const client = fakeClient({
      v1: {
        containerVersionId: 'v1',
        tag: [{ tagId: 'no-gestionado', name: 'Tag manual', type: 'html' }],
        trigger: [],
      },
    });

    await reconcileAfterPublish(client, otherProperty, 'v1', 'maria@ejemplo.com');

    expect(await liveRowsFor(otherProperty.alias)).toHaveLength(0);
  });

  it('fusiona parameterDescriptions del pending item APROBADO en los parámetros del catálogo', async () => {
    const descProperty = { ...property, alias: `${property.alias}-desc` };
    await recordAgentEntity(descProperty.alias, 'tag', 'tagDesc');
    const { id: pendingItemId } = await registerPendingItem(
      descProperty.alias,
      'ws1',
      { entityType: 'tag', entityId: 'tagDesc', entityName: '[Agent] GA4 - purchase' },
      { baseUrl: 'https://ejemplo.com', interactions: [], expectedEvent: 'purchase' },
      { currency: 'Moneda de la compra.' }
    );
    await updatePendingItemQaResult(pendingItemId, 'approved', {
      passed: true,
      expectedEvent: 'purchase',
      observedDataLayer: [{ event: 'purchase', currency: 'USD' }],
    });
    const client = fakeClient({
      v1: {
        containerVersionId: 'v1',
        tag: [
          {
            tagId: 'tagDesc',
            name: '[Agent] GA4 - purchase',
            type: 'gaawe',
            parameter: [{ key: 'currency', value: 'USD', type: 'template' }],
          },
        ],
        trigger: [],
      },
    });

    await reconcileAfterPublish(client, descProperty, 'v1', 'maria@ejemplo.com');

    const rows = await liveRowsFor(descProperty.alias);
    expect(rows[0].parameters).toEqual([
      { name: 'currency', source: 'USD', type: 'string', description: 'Moneda de la compra.' },
    ]);
  });

  it('una description ya existente en la fila live nunca se pisa con una republicación (ni de la IA ni de un valor viejo)', async () => {
    const preserveProperty = { ...property, alias: `${property.alias}-preserve` };
    await recordAgentEntity(preserveProperty.alias, 'tag', 'tagPreserve');
    const client = fakeClient({
      v1: {
        containerVersionId: 'v1',
        tag: [
          {
            tagId: 'tagPreserve',
            name: '[Agent] GA4 - purchase',
            type: 'gaawe',
            parameter: [{ key: 'currency', value: 'USD', type: 'template' }],
          },
        ],
        trigger: [],
      },
    });
    await reconcileAfterPublish(client, preserveProperty, 'v1', 'maria@ejemplo.com');
    const [before] = await liveRowsFor(preserveProperty.alias);
    await updateCatalogParameterDescription(preserveProperty.alias, before!.id, 'currency', 'Corregida a mano.');

    // Se vuelve a publicar la misma versión, sin ninguna description nueva de la IA en el pending item.
    await reconcileAfterPublish(client, preserveProperty, 'v1', 'maria@ejemplo.com');

    const [after] = await liveRowsFor(preserveProperty.alias);
    expect(after!.parameters).toEqual([
      { name: 'currency', source: 'USD', type: 'string', description: 'Corregida a mano.' },
    ]);
  });

  it('es idempotente: reconciliar dos veces la misma versión no duplica filas', async () => {
    const idempotentProperty = { ...property, alias: `${property.alias}-idem` };
    await recordAgentEntity(idempotentProperty.alias, 'tag', 'tagX');
    const client = fakeClient({
      v1: { containerVersionId: 'v1', tag: [{ tagId: 'tagX', name: '[Agent] evento_x', type: 'gaawe' }], trigger: [] },
    });

    await reconcileAfterPublish(client, idempotentProperty, 'v1', 'maria@ejemplo.com');
    await reconcileAfterPublish(client, idempotentProperty, 'v1', 'maria@ejemplo.com');

    expect(await liveRowsFor(idempotentProperty.alias)).toHaveLength(1);
  });
});

describe('reconcileAfterRollback', () => {
  it('marca rolled_back lo que ya no está en la versión restaurada, y live lo que sí', async () => {
    const rollbackProperty = { ...property, alias: `${property.alias}-rollback` };
    await recordAgentEntity(rollbackProperty.alias, 'tag', 'tagOld');
    await recordAgentEntity(rollbackProperty.alias, 'tag', 'tagKept');

    const client = fakeClient({
      v2: {
        containerVersionId: 'v2',
        tag: [
          { tagId: 'tagOld', name: '[Agent] evento_viejo', type: 'gaawe' },
          { tagId: 'tagKept', name: '[Agent] evento_que_sigue', type: 'gaawe' },
        ],
        trigger: [],
      },
      v1: {
        containerVersionId: 'v1',
        tag: [{ tagId: 'tagKept', name: '[Agent] evento_que_sigue', type: 'gaawe' }],
        trigger: [],
      },
    });

    // Publicación normal de v2: ambos eventos quedan 'active'.
    await reconcileAfterPublish(client, rollbackProperty, 'v2', 'maria@ejemplo.com');
    expect(await liveRowsFor(rollbackProperty.alias)).toHaveLength(2);

    // Rollback a v1: solo "evento_que_sigue" está en la versión restaurada.
    await reconcileAfterRollback(client, rollbackProperty, 'v1', 'carlos@ejemplo.com');

    const live = await liveRowsFor(rollbackProperty.alias);
    expect(live.map((r) => r.tagName).sort()).toEqual(['evento_que_sigue']);

    const rows = await db
      .select()
      .from(publishedEventsCatalog)
      .where(eq(publishedEventsCatalog.propertyAlias, rollbackProperty.alias));
    const rolledBack = rows.find((r) => r.tagName === 'evento_viejo');
    expect(rolledBack?.status).toBe('rolled_back');
  });
});
