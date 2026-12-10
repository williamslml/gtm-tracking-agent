/**
 * Único carve-out a "el catálogo es de solo lectura" — ver
 * src/catalog/update-parameter-description.ts. Nunca borra: no existe
 * ninguna función/parámetro que acepte limpiar `description` a vacío.
 */
import { describe, it, expect } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { publishedEventsCatalog } from '../src/db/schema.js';
import { updateCatalogParameterDescription } from '../src/catalog/update-parameter-description.js';

async function seedRow(propertyAlias: string, id: string, parameters: unknown): Promise<void> {
  await db.insert(publishedEventsCatalog).values({
    id,
    propertyAlias,
    eventName: 'purchase',
    tagName: 'GA4 - purchase',
    triggerName: 'Confirmación de compra',
    triggerCondition: 'evento en dataLayer',
    parameters,
    status: 'active',
    containerVersionId: 'v1',
    publishedAt: new Date('2026-01-01'),
    approvedBy: 'ana@ejemplo.com',
  });
}

describe('updateCatalogParameterDescription', () => {
  it('agrega description a un parámetro que no tenía', async () => {
    const alias = `upd-${Math.random()}`;
    await seedRow(alias, 'row1', [{ name: 'currency', source: 'USD', type: 'string' }]);

    const result = await updateCatalogParameterDescription(alias, 'row1', 'currency', 'Moneda de la compra.');

    expect(result.parameters).toEqual([
      { name: 'currency', source: 'USD', type: 'string', description: 'Moneda de la compra.' },
    ]);
    const [persisted] = await db.select().from(publishedEventsCatalog).where(eq(publishedEventsCatalog.id, 'row1'));
    expect(persisted!.parameters).toEqual(result.parameters);
  });

  it('corrige una description ya existente, sin tocar los demás parámetros', async () => {
    const alias = `upd-${Math.random()}`;
    await seedRow(alias, 'row2', [
      { name: 'currency', source: 'USD', type: 'string', description: 'Descripción vieja.' },
      { name: 'value', source: '149.99', type: 'number', description: 'Monto de la compra.' },
    ]);

    const result = await updateCatalogParameterDescription(alias, 'row2', 'currency', 'Moneda de la compra.');

    expect(result.parameters).toEqual([
      { name: 'currency', source: 'USD', type: 'string', description: 'Moneda de la compra.' },
      { name: 'value', source: '149.99', type: 'number', description: 'Monto de la compra.' },
    ]);
  });

  it('rechaza una fila de catálogo inexistente', async () => {
    await expect(
      updateCatalogParameterDescription('alguna-propiedad', 'no-existe', 'currency', 'x')
    ).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });

  it('rechaza si la fila existe pero no pertenece a esa propiedad (defensa en profundidad, no solo el rol)', async () => {
    const alias = `upd-${Math.random()}`;
    await seedRow(alias, 'row3', [{ name: 'currency', source: 'USD', type: 'string' }]);

    await expect(updateCatalogParameterDescription('otra-propiedad', 'row3', 'currency', 'x')).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });

  it('rechaza un nombre de parámetro que no existe en esa fila', async () => {
    const alias = `upd-${Math.random()}`;
    await seedRow(alias, 'row4', [{ name: 'currency', source: 'USD', type: 'string' }]);

    await expect(updateCatalogParameterDescription(alias, 'row4', 'no_existe', 'x')).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });
});
