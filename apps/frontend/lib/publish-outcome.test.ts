/**
 * Helper compartido de estado de publicación (lib/publish-outcome.ts): la cola
 * de Aprobación ya filtró por QA antes de mostrar nada
 * (isReadyForApprovalQueue), así que acá no hay "bloqueado" — solo el estado
 * real de cada entidad (agregado/editado/eliminado/pausado), único vocabulario
 * consumido por el Panel de aprobación y el popup de confirmación.
 */
import { describe, it, expect } from 'vitest';
import { bucketStateLabel, entityStateLabel, isApprovedForPublish, isPausedTag } from './publish-outcome';
import type { GtmEntity, PendingItem } from './types';

const tag = (overrides: Partial<GtmEntity> & { entityId: string }): GtmEntity => ({
  entityType: 'tag',
  name: overrides.entityId,
  raw: {},
  ...overrides,
});

const pending = (overrides: Partial<PendingItem> & { entityId: string }): PendingItem => ({
  id: `pending-${overrides.entityId}`,
  workspaceId: 'ws1',
  entityType: 'tag',
  entityName: `[Agent] ${overrides.entityId}`,
  requestedAt: '2026-01-01T00:00:00Z',
  qaStatus: 'pending',
  qaSpec: { expectedEvent: overrides.entityId },
  lastQaResult: null,
  ...overrides,
});

describe('isPausedTag', () => {
  it('true solo para un tag con raw.paused === true', () => {
    expect(isPausedTag(tag({ entityId: 'tag-pausado', raw: { paused: true } }))).toBe(true);
    expect(isPausedTag(tag({ entityId: 'tag-activo' }))).toBe(false);
    expect(isPausedTag({ entityType: 'trigger', entityId: 'trig-1', name: 'x', raw: { paused: true } })).toBe(false);
  });
});

describe('bucketStateLabel', () => {
  it('devuelve el vocabulario fijo por bucket', () => {
    expect(bucketStateLabel('added')).toEqual({ label: 'Agregado', variant: 'success' });
    expect(bucketStateLabel('modified')).toEqual({ label: 'Modificado', variant: 'info' });
    expect(bucketStateLabel('removed')).toEqual({ label: 'Eliminado', variant: 'destructive' });
  });
});

describe('entityStateLabel', () => {
  it('un tag activo toma el estado de su bucket', () => {
    expect(entityStateLabel(tag({ entityId: 'tag-ok' }), 'added')).toEqual({ label: 'Agregado', variant: 'success' });
    expect(entityStateLabel(tag({ entityId: 'tag-mod' }), 'modified')).toEqual({ label: 'Modificado', variant: 'info' });
  });

  it('un tag pausado siempre muestra Pausado, sin importar el bucket (es un estado real de GTM, no una predicción)', () => {
    expect(entityStateLabel(tag({ entityId: 'tag-pausado', raw: { paused: true } }), 'added')).toEqual({
      label: 'Pausado',
      variant: 'warning',
    });
    expect(entityStateLabel(tag({ entityId: 'tag-pausado' }), 'removed')).not.toEqual({
      label: 'Pausado',
      variant: 'warning',
    });
  });
});

describe('isApprovedForPublish — el filtro de Aprobación', () => {
  it('sin pending item se considera aprobado (nunca necesitó QA: legado/rename/pausa)', () => {
    expect(isApprovedForPublish(undefined)).toBe(true);
  });

  it('qaStatus approved sin rechazo → listo para publicar', () => {
    expect(isApprovedForPublish(pending({ entityId: 'tag-ok', qaStatus: 'approved' }))).toBe(true);
  });

  it('pending / in_review no pasan el filtro', () => {
    expect(isApprovedForPublish(pending({ entityId: 'tag-a' }))).toBe(false);
    expect(isApprovedForPublish(pending({ entityId: 'tag-b', qaStatus: 'in_review' }))).toBe(false);
  });

  it('rechazado no pasa el filtro aunque el qaStatus haya vuelto a approved (el rechazo manda)', () => {
    expect(
      isApprovedForPublish(
        pending({ entityId: 'tag-rech', qaStatus: 'approved', rejectedAt: '2026-01-02T00:00:00Z' })
      )
    ).toBe(false);
  });
});
