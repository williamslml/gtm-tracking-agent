/**
 * Ver ARCHITECTURE.md sección 12.2 — contrato de evento multi-contenedor.
 */
import { describe, it, expect } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { eventContracts } from '../src/db/schema.js';
import { recordEventContract } from '../src/gtm/contracts.js';

describe('recordEventContract', () => {
  it('inserta el contrato con el mecanismo y el schema de parámetros', async () => {
    const { id } = await recordEventContract({
      eventName: 'recarga_click',
      emitterProperty: 'propiedadA',
      receiverProperty: 'propiedadB',
      parametersSchema: { monto: 'number', metodo_pago: 'string' },
      mechanism: 'dataLayer',
    });

    const [row] = await db.select().from(eventContracts).where(eq(eventContracts.id, id));
    expect(row).toBeDefined();
    expect(row.eventName).toBe('recarga_click');
    expect(row.emitterProperty).toBe('propiedadA');
    expect(row.receiverProperty).toBe('propiedadB');
    expect(row.mechanism).toBe('dataLayer');
    expect(row.parametersSchema).toEqual({ monto: 'number', metodo_pago: 'string' });
    expect(row.emitterItemId).toBeNull();
  });
});
