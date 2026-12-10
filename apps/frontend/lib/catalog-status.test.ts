import { describe, expect, it } from 'vitest';
import { CATALOG_STATUS_LABEL } from './catalog-status';
import { EVENT_STATUS_LABEL } from './event-status';

describe('CATALOG_STATUS_LABEL', () => {
  it('muestra «Revertido» para un evento que un rollback sacó de la versión publicada', () => {
    expect(CATALOG_STATUS_LABEL.rolled_back).toBe('Revertido');
  });

  it('no reutiliza «Inactivo», que significa «todavía sin datos»', () => {
    expect(CATALOG_STATUS_LABEL.rolled_back).not.toBe(EVENT_STATUS_LABEL.inactivo);
  });
});
