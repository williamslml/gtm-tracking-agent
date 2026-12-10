/** Qué items quedan rechazados desde el panel de Aprobación. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { markPendingItemsRejected } from '../src/approval/rejections.js';
import { computeWorkspaceDiff } from '../src/approval/diff.js';
import { registerPendingItem, updatePendingItemQaResult } from '../src/gtm/pending-items.js';
import { db } from '../src/db/client.js';
import { pendingItems } from '../src/db/schema.js';

vi.mock('../src/approval/diff.js', () => ({ computeWorkspaceDiff: vi.fn() }));

const WORKSPACE_ID = 'ws-reject';
let alias: string;

async function approvedItem(tagId: string): Promise<string> {
  const { id } = await registerPendingItem(
    alias,
    WORKSPACE_ID,
    { entityType: 'tag', entityId: tagId, entityName: `[Agent] GA4 - ${tagId}` },
    { baseUrl: 'x', interactions: [], expectedEvent: tagId }
  );
  await updatePendingItemQaResult(id, 'approved', { passed: true });
  return id;
}

async function isRejected(id: string): Promise<boolean> {
  const [row] = await db.select().from(pendingItems).where(eq(pendingItems.id, id));
  return row!.rejectedAt !== null;
}

function entity(entityId: string, name: string) {
  return { entityId, name, raw: { tagId: entityId, name } };
}

beforeEach(() => {
  alias = `reject-test-${Math.random()}`;
  vi.mocked(computeWorkspaceDiff).mockResolvedValue({
    liveStatus: 'available',
    live: { tags: [entity('publicado', 'a')], triggers: [], variables: [] },
    workspace: { tags: [entity('publicado', 'a'), entity('nuevo', 'b')], triggers: [], variables: [] },
  } as never);
});

describe('markPendingItemsRejected', () => {
  it('rechaza un item marcado aunque ya haya pasado el QA', async () => {
    const id = await approvedItem('nuevo');
    await markPendingItemsRejected({ propertyAlias: alias, workspaceId: WORKSPACE_ID, itemIds: [id] });
    expect(await isRejected(id)).toBe(true);
  });

  it('sin selección rechaza lo que está por publicarse y deja lo ya publicado', async () => {
    const nuevo = await approvedItem('nuevo');
    const publicado = await approvedItem('publicado');
    await markPendingItemsRejected({ propertyAlias: alias, workspaceId: WORKSPACE_ID });
    expect(await isRejected(nuevo)).toBe(true);
    expect(await isRejected(publicado)).toBe(false);
  });

  it('si no se puede leer lo publicado no marca nada', async () => {
    const id = await approvedItem('nuevo');
    vi.mocked(computeWorkspaceDiff).mockResolvedValue({ liveStatus: 'unavailable' } as never);
    await expect(markPendingItemsRejected({ propertyAlias: alias, workspaceId: WORKSPACE_ID })).rejects.toThrow();
    expect(await isRejected(id)).toBe(false);
  });
});
