/**
 * Contexto completo del tag (Fase 1 del plan de QA por contexto) — ver
 * lib/tag-context.ts. Las relaciones salen del `raw` de GTM (mismo shape que
 * describe src/gtm/types.ts): firingTriggerId por ID, templates `{{...}}` en
 * parámetros (con y sin prefijo `[Agent] `) y parámetros planos key → value.
 */
import { describe, it, expect } from 'vitest';
import { buildTagContexts, type ApprovalGroupRow } from './tag-context';
import type { GtmEntity } from './types';

function tag(id: string, name: string, raw: Record<string, unknown> = {}): GtmEntity {
  return { entityType: 'tag', entityId: id, name, raw };
}

function trigger(id: string, name: string): GtmEntity {
  return { entityType: 'trigger', entityId: id, name, raw: { type: 'CLICK' } };
}

function variable(id: string, name: string, raw: Record<string, unknown> = {}): GtmEntity {
  return { entityType: 'variable', entityId: id, name, raw: raw.type ? { type: raw.type } : { type: 'v', ...raw } };
}

const row = (entity: GtmEntity): ApprovalGroupRow => ({ entity });

describe('buildTagContexts', () => {
  it('arma el contexto: triggers del firingTriggerId, parámetros planos y variables de {{...}} dentro del tag', () => {
    const result = buildTagContexts([
      row(trigger('t-1', 'Click botón "Comprar"')),
      row(variable('v-1', 'dlv - moneda')),
      row(
        tag('tag-1', 'GA4 - purchase', {
          type: 'gaawe',
          firingTriggerId: ['t-1'],
          parameter: [
            { key: 'measurementId', value: 'G-XXXX' },
            { key: 'currency', value: '{{dlv - moneda}}' },
          ],
        })
      ),
    ]);

    expect(result.contexts).toHaveLength(1);
    const [context] = result.contexts;
    expect(context.tag.entity.entityId).toBe('tag-1');
    expect(context.triggers.map((child) => child.entity.entityId)).toEqual(['t-1']);
    expect(context.parameters).toEqual([
      { key: 'measurementId', value: 'G-XXXX', kind: 'literal' },
      { key: 'currency', value: '{{dlv - moneda}}', kind: 'template', variableId: 'dlv - moneda' },
    ]);
    expect(context.variables.map((child) => child.entity.entityId)).toEqual(['v-1']);
    expect(result.unattached).toHaveLength(0);
  });

  it('normaliza el prefijo [Agent] en ambos lados (raw con prefijo, nombre sin prefijo y viceversa)', () => {
    const result = buildTagContexts([
      row(variable('v-1', 'dlv - moneda')),
      row(tag('tag-1', 'GA4 - purchase', { parameter: [{ key: 'currency', value: '{{[Agent] dlv - moneda}}' }] })),
    ]);

    expect(result.contexts[0].variables.map((child) => child.entity.entityId)).toEqual(['v-1']);
  });

  it('mantiene el orden de los triggers según firingTriggerId, sin importar el orden de llegada de las filas', () => {
    const result = buildTagContexts([
      row(trigger('t-1', 'Click A')),
      row(trigger('t-2', 'Click B')),
      row(tag('tag-1', 'GA4 - x', { firingTriggerId: ['t-2', 't-1'] })),
    ]);

    expect(result.contexts[0].triggers.map((child) => child.entity.entityId)).toEqual(['t-2', 't-1']);
  });

  it('aplanar listas de parámetros de GTM: las entradas con key + value salen planas, en orden', () => {
    const result = buildTagContexts([
      row(
        tag('tag-1', 'GA4 - carrito', {
          parameter: [
            {
              key: 'products',
              type: 'list',
              list: [
                { key: 'item_id', value: '{{dlv - item}}' },
                { key: 'quantity', value: '2' },
              ],
            },
          ],
        })
      ),
    ]);

    expect(result.contexts[0].parameters).toEqual([
      { key: 'item_id', value: '{{dlv - item}}', kind: 'template', variableId: 'dlv - item' },
      { key: 'quantity', value: '2', kind: 'literal' },
    ]);
  });

  it('triggers y variables que ninguna cabecera referencia quedan en "Sin tag asociado"', () => {
    const result = buildTagContexts([
      row(trigger('t-1', 'Click botón "Comprar"')),
      row(variable('v-1', 'dlv - moneda')),
      row(tag('tag-1', 'GA4 - purchase', { firingTriggerId: ['t-1'] })),
    ]);

    expect(result.unattached.map((unattached) => unattached.entity.entityId)).toEqual(['v-1']);
    expect(result.contexts[0].triggers.map((child) => child.entity.entityId)).toEqual(['t-1']);
  });

  it('un trigger compartido disparando 2 tags queda dentro de AMBOS contextos', () => {
    const result = buildTagContexts([
      row(trigger('t-1', 'Click Compartido')),
      row(tag('tag-1', 'Tag A', { firingTriggerId: ['t-1'] })),
      row(tag('tag-2', 'Tag B', { firingTriggerId: ['t-1'] })),
    ]);

    expect(result.contexts).toHaveLength(2);
    expect(result.contexts[0].triggers.map((child) => child.entity.entityId)).toEqual(['t-1']);
    expect(result.contexts[1].triggers.map((child) => child.entity.entityId)).toEqual(['t-1']);
    expect(result.unattached).toHaveLength(0);
  });

  it('un tag sin relación queda como contexto vacío (fila propia, sin composición), nunca en unattached', () => {
    const result = buildTagContexts([
      row(trigger('t-1', 'Click Botón')),
      row(tag('tag-1', 'Custom HTML', { type: 'html' })),
    ]);

    expect(result.contexts).toHaveLength(1);
    expect(result.contexts[0].triggers).toHaveLength(0);
    expect(result.contexts[0].parameters).toHaveLength(0);
    expect(result.unattached.map((unattached) => unattached.entity.entityId)).toEqual(['t-1']);
  });

  it('un PendingItem sin entidad en el workspace (entityId borrado) no rompe el arranque y cae como huérfano', () => {
    const result = buildTagContexts([
      {
        entity: trigger('t-old', 'Trigger borrado'),
        pendingItem: {
          id: 'p-1',
          workspaceId: 'w',
          entityType: 'trigger',
          entityId: 't-old',
          entityName: 'Trigger borrado',
          requestedAt: '',
          qaStatus: 'pending',
          qaSpec: {},
          lastQaResult: null,
        } as ApprovalGroupRow['pendingItem'],
      },
    ]);

    expect(result.contexts).toHaveLength(0);
    expect(result.unattached.map((unattached) => unattached.entity.entityId)).toEqual(['t-old']);
  });
});
