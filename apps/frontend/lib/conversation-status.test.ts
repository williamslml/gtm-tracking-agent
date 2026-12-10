import { describe, expect, it } from 'vitest';
import { isPublishedConversation } from './conversation-status';
import type { CatalogRow } from './types';

const register = (entityName: string, at: number) => ({
  parts: [{ type: 'dynamic-tool', toolCallId: entityName, toolName: 'gtm_register_pending_item', state: 'output-available', input: { entity: { entityName } }, output: { registered: true } }],
  metadata: { stepTimes: { [entityName]: at } },
});
const row = (tagName: string, publishedAt: string) => ({ tagName, status: 'active', publishedAt }) as CatalogRow;
const noon = Date.parse('2026-12-05T12:00:00Z');

describe('conversación publicada', () => {
  const messages = [register('[Agent] Clic', noon), register('GA4 - Clic', noon)];

  it('se cierra solo cuando todo lo registrado está publicado después de registrarlo', () => {
    expect(isPublishedConversation(messages, [row('Clic', '2026-12-05T13:00:00Z')])).toBe(false);
    expect(isPublishedConversation(messages, [row('Clic', '2026-12-05T13:00:00Z'), row('GA4 - Clic', '2026-12-05T13:00:00Z')])).toBe(true);
    expect(isPublishedConversation(messages, [row('Clic', '2026-12-05T11:00:00Z'), row('GA4 - Clic', '2026-12-05T13:00:00Z')])).toBe(false);
  });

  it('reabierta, espera una publicación nueva', () => {
    const catalog = [row('Clic', '2026-12-05T13:00:00Z'), row('GA4 - Clic', '2026-12-05T13:00:00Z')];
    expect(isPublishedConversation(messages, catalog, Date.parse('2026-12-05T14:00:00Z'))).toBe(false);
  });

  it('una conversación sin nada registrado no se cierra', () => {
    expect(isPublishedConversation([{ parts: [] }], [row('Clic', '2026-12-05T13:00:00Z')])).toBe(false);
  });
});
