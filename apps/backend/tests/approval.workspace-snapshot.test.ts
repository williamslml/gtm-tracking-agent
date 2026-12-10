import { describe, expect, it, vi } from 'vitest';
import { createWorkspaceReader } from '../src/approval/workspace-snapshot.js';
import { createVersionCache } from '../src/stape/version-cache.js';

const property = { alias: 'sitio', accountId: '10', containerId: '20' } as never;

function client() {
  const state = { tagFingerprint: 'a', latest: '7' };
  const calls = {
    listTags: vi.fn(async () => [{ tagId: '1', fingerprint: state.tagFingerprint }]),
    listTriggers: vi.fn(async () => []),
    listVariables: vi.fn(async () => []),
    getWorkspaceStatus: vi.fn(async () => ({ workspaceChange: [{ tag: { tagId: '1', fingerprint: state.tagFingerprint } }] })),
    listVersions: vi.fn(async () => [{ containerVersionId: state.latest }]),
  };
  return { state, calls };
}

describe('lectura del workspace para mostrar', () => {
  it('reutiliza la lectura mientras no cambien el estado ni la última versión', async () => {
    const { state, calls } = client();
    const read = createWorkspaceReader(createVersionCache(false));
    const run = () => read(calls as never, property, '3');

    await run();
    expect((await run()).tags).toEqual([{ tagId: '1', fingerprint: 'a' }]);
    expect(calls.listTags).toHaveBeenCalledTimes(1);

    state.tagFingerprint = 'b';
    expect((await run()).tags[0]!.fingerprint).toBe('b');
    state.latest = '8';
    await run();
    expect(calls.listTags).toHaveBeenCalledTimes(3);
  });

  it('si no puede saber si cambió, lee todo', async () => {
    const { calls } = client();
    calls.getWorkspaceStatus.mockRejectedValue(new Error('sin red'));
    const read = createWorkspaceReader(createVersionCache(false));
    await read(calls as never, property, '3');
    await read(calls as never, property, '3');
    expect(calls.listTags).toHaveBeenCalledTimes(2);
  });
});
