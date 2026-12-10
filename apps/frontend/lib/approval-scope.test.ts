import { describe, expect, it } from 'vitest';
import { ALL_PROPERTIES, approvalScope } from './approval-scope';
import { countReadyForApproval } from './sidebar-badges';
import type { PendingItem, WorkspaceDiff } from './types';

const diffWithTags = (count: number): WorkspaceDiff =>
  ({
    live: { tags: [], triggers: [], variables: [] },
    workspace: {
      tags: Array.from({ length: count }, (_, index) => ({ entityType: 'tag', entityId: String(index + 1), name: `tag ${index + 1}`, raw: {} })),
      triggers: [],
      variables: [],
    },
    delta: undefined,
    customHtmlDiffs: [],
    pauseReasons: {},
  }) as unknown as WorkspaceDiff;

describe('approvalScope', () => {
  it('sin elección cuenta solo la primera propiedad activa, igual que la pantalla', () => {
    expect(approvalScope(['a', 'b'], null)).toEqual({ aliases: ['a'], isAll: false });
  });

  it('una propiedad elegida y activa manda; una que ya no está activa se ignora', () => {
    expect(approvalScope(['a', 'b'], 'b')).toEqual({ aliases: ['b'], isAll: false });
    expect(approvalScope(['a', 'b'], 'c')).toEqual({ aliases: ['a'], isAll: false });
  });

  it('«Todos» cuenta las dos propiedades; con una sola activa no hay modo «Todos»', () => {
    expect(approvalScope(['a', 'b'], ALL_PROPERTIES)).toEqual({ aliases: ['a', 'b'], isAll: true });
    expect(approvalScope(['a'], ALL_PROPERTIES)).toEqual({ aliases: ['a'], isAll: false });
  });

  it('sin propiedades activas no hay nada que contar', () => {
    expect(approvalScope([], null)).toEqual({ aliases: [], isAll: false });
  });

  it('el número del menú es la suma de la misma función que usa la lista, solo de lo visible', () => {
    const counts: Record<string, number> = { a: countReadyForApproval(diffWithTags(21), [] as PendingItem[]), b: countReadyForApproval(diffWithTags(6), []) };
    const total = (viewed: string | null) => approvalScope(['a', 'b'], viewed).aliases.reduce((sum, alias) => sum + counts[alias], 0);

    expect(counts.a).toBe(21);
    expect(total(null)).toBe(21);
    expect(total('b')).toBe(6);
    expect(total(ALL_PROPERTIES)).toBe(27);
  });
});
