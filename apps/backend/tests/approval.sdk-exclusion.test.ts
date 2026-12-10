/**
 * Exclusión del tag del SDK de tracking en el Panel de aprobación
 * (decisión protegida del producto, ver CLAUDE.md y SECURITY.md): el SDK se
 * auto-publica y no se revisa — nunca aparece en Aprobación, Catálogo,
 * Pendientes, Monitoreo ni Chat.
 *
 * Hace falta este filtro porque desde que `ensureTrackingSdkInstalled` refresca
 * el html del tag sin publicar, el diff contra la versión publicada lo muestra
 * como modificado.
 */
import { describe, it, expect } from 'vitest';

import { withoutTrackingSdkInstall, type WorkspaceDiff } from '../src/approval/diff.js';

const sdkTag = {
  entityType: 'tag' as const,
  entityId: '18',
  name: '[Agent] SDK de Tracking',
  raw: { tagId: '18' },
};
const eventTag = {
  entityType: 'tag' as const,
  entityId: '44',
  name: '[Agent] button_click - Hero',
  raw: { tagId: '44' },
};

function diffWith(tags: (typeof sdkTag)[]): WorkspaceDiff {
  return {
    live: { tags: [], triggers: [], variables: [] },
    workspace: { tags, triggers: [], variables: [] },
    delta: null,
    customHtmlDiffs: [
      { tagId: '18', tagName: '[Agent] SDK de Tracking', changes: [] },
      { tagId: '44', tagName: '[Agent] button_click - Hero', changes: [] },
    ],
    pauseReasons: {},
  };
}

describe('withoutTrackingSdkInstall', () => {
  it('saca el tag del SDK del workspace y de los diffs de Custom HTML, con o sin prefijo', () => {
    const filtered = withoutTrackingSdkInstall(diffWith([eventTag, sdkTag, { ...sdkTag, name: 'SDK de Tracking' }]));

    expect(filtered.workspace.tags.map((tag) => tag.entityId)).toEqual(['44']);
    expect(filtered.customHtmlDiffs.map((entry) => entry.tagId)).toEqual(['44']);
  });

  it('no toca nada más del diff (los tags del agente siguen ahí)', () => {
    const original = diffWith([eventTag]);
    const filtered = withoutTrackingSdkInstall(original);

    expect(filtered.workspace.tags).toHaveLength(1);
    expect(filtered.live).toEqual(original.live);
    expect(filtered.pauseReasons).toEqual(original.pauseReasons);
  });
});
