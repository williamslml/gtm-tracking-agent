import { describe, expect, it, vi } from 'vitest';
import type { Page } from 'playwright';
import { waitForTrackerRegistration } from '../src/browser/qa-interactions.js';

describe('waitForTrackerRegistration', () => {
  it('si el SDK no registra el evento, dice esa causa', async () => {
    const timeout = Object.assign(new Error('page.waitForFunction: Timeout 5000ms exceeded.'), {
      name: 'TimeoutError',
    });
    const page = { waitForFunction: vi.fn().mockRejectedValue(timeout) } as unknown as Page;

    await expect(waitForTrackerRegistration(page, { id: 'evt-1' }, 5000)).rejects.toThrow(
      'Timeout: el SDK de la página no registró el evento "evt-1" en 5 segundos.'
    );
  });
});
