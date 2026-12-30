import { describe, expect, it, vi } from 'vitest';
import { listAllPages } from '../src/gtm/api/paths.js';

describe('listAllPages', () => {
  it('junta todas las páginas', async () => {
    const read = vi.fn(async (token?: string): Promise<[string[], string | null]> =>
      token ? [['b'], null] : [['a'], 'siguiente']
    );
    expect(await listAllPages(read)).toEqual(['a', 'b']);
  });

  it('una lista que no termina falla en vez de devolverse a medias', async () => {
    const read = vi.fn(async (): Promise<[string[], string]> => [['a'], 'otra']);
    await expect(listAllPages(read)).rejects.toThrow(/demasiado larga/);
    expect(read).toHaveBeenCalledTimes(100);
  });
});
