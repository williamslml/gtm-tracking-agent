/**
 * computeEntityDiff recalcula agregados/modificados/eliminados del lado
 * del cliente — el `delta` de jsondiffpatch que también viaja en la
 * respuesta es demasiado técnico para el Panel de aprobación (ver
 * REQUIREMENTS.md "④" y el comentario del módulo).
 */
import { describe, it, expect } from 'vitest';
import { computeEntityDiff } from './entity-diff';
import type { ContainerState, GtmEntity } from './types';

function entity(entityId: string, raw: unknown = {}): GtmEntity {
  return { entityType: 'tag', entityId, name: `Tag ${entityId}`, raw };
}

function state(tags: GtmEntity[]): ContainerState {
  return { tags, triggers: [], variables: [] };
}

describe('computeEntityDiff', () => {
  it('una entidad en workspace pero no en live es "agregada"', () => {
    const result = computeEntityDiff(state([]), state([entity('t1')]));

    expect(result.added.map((e) => e.entityId)).toEqual(['t1']);
    expect(result.modified).toEqual([]);
    expect(result.removed).toEqual([]);
  });

  it('una entidad en live pero no en workspace es "eliminada"', () => {
    const result = computeEntityDiff(state([entity('t1')]), state([]));

    expect(result.removed.map((e) => e.entityId)).toEqual(['t1']);
    expect(result.added).toEqual([]);
  });

  it('misma entidad con el mismo raw en ambos lados no aparece en ningún lado', () => {
    const raw = { name: 'GA4', paused: false };
    const result = computeEntityDiff(state([entity('t1', raw)]), state([entity('t1', raw)]));

    expect(result.added).toEqual([]);
    expect(result.modified).toEqual([]);
    expect(result.removed).toEqual([]);
  });

  it('mismo raw pero con claves en distinto orden no cuenta como "modificada"', () => {
    const result = computeEntityDiff(
      state([entity('t1', { name: 'GA4', paused: false })]),
      state([entity('t1', { paused: false, name: 'GA4' })])
    );

    expect(result.modified).toEqual([]);
    expect(result.added).toEqual([]);
    expect(result.removed).toEqual([]);
  });

  it('misma entidad con raw distinto en cada lado es "modificada"', () => {
    const result = computeEntityDiff(state([entity('t1', { paused: false })]), state([entity('t1', { paused: true })]));

    expect(result.modified.map((e) => e.entityId)).toEqual(['t1']);
    expect(result.added).toEqual([]);
    expect(result.removed).toEqual([]);
  });

  it('combina tags/triggers/variables en las mismas tres listas', () => {
    const trigger: GtmEntity = { entityType: 'trigger', entityId: 'tr1', name: 'Click', raw: {} };
    const variable: GtmEntity = { entityType: 'variable', entityId: 'v1', name: 'dlv', raw: {} };
    const workspace: ContainerState = { tags: [entity('t1')], triggers: [trigger], variables: [variable] };

    const result = computeEntityDiff({ tags: [], triggers: [], variables: [] }, workspace);

    expect(result.added.map((e) => e.entityId).sort()).toEqual(['t1', 'tr1', 'v1']);
  });

  describe('bug real encontrado (2026-09-15, reportado por el usuario): un tag ya publicado, sin ningún cambio real, aparecía como "Editado" para siempre', () => {
    it('ignora path/workspaceId/tagManagerUrl al comparar — la copia de un workspace siempre los trae y la de una versión publicada nunca, sin que sea un cambio real', () => {
      const live = entity('t1', { name: 'GA4', type: 'html', paused: false, fingerprint: 'abc' });
      const workspace = entity('t1', {
        name: 'GA4',
        type: 'html',
        paused: false,
        fingerprint: 'abc',
        path: 'accounts/1/containers/2/workspaces/5/tags/18',
        workspaceId: '5',
        tagManagerUrl: 'https://tagmanager.google.com/#/container/accounts/1/containers/2/workspaces/5/tags/18?apiLink=tag',
      });

      const result = computeEntityDiff(state([live]), state([workspace]));

      expect(result.modified).toEqual([]);
      expect(result.added).toEqual([]);
      expect(result.removed).toEqual([]);
    });

    it('un cambio real de configuración sigue detectándose aunque también cambien path/workspaceId/tagManagerUrl', () => {
      const live = entity('t1', { paused: false, path: 'accounts/1/containers/2/workspaces/4/tags/18' });
      const workspace = entity('t1', { paused: true, path: 'accounts/1/containers/2/workspaces/5/tags/18' });

      const result = computeEntityDiff(state([live]), state([workspace]));

      expect(result.modified.map((e) => e.entityId)).toEqual(['t1']);
    });
  });
});
