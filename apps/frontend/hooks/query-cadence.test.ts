import { describe, expect, it } from 'vitest';
import { WORKSPACE_DIFF_STALE_TIME_MS } from './use-approval';
import { SIDEBAR_BADGE_REFRESH_MS } from './use-sidebar-badge-counts';
import { WORKSPACES_STALE_TIME_MS } from './use-workspaces';

describe('cadencia de consultas costosas de GTM', () => {
  it('comparte una ventana fresca de al menos un minuto para evitar refetch al navegar', () => {
    expect(WORKSPACE_DIFF_STALE_TIME_MS).toBeGreaterThanOrEqual(60_000);
    expect(WORKSPACES_STALE_TIME_MS).toBeGreaterThanOrEqual(60_000);
    expect(SIDEBAR_BADGE_REFRESH_MS).toBeGreaterThanOrEqual(60_000);
  });
});
