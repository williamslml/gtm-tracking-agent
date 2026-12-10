/**
 * Ver REQUIREMENTS.md "⑤ Catálogo de eventos" — "Buscador y filtros por
 * propiedad, estado, y rango de fecha". Compartido entre gtm_export_catalog
 * y las rutas de lectura (src/catalog/routes.ts) — ver src/catalog/query.ts.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { db } from '../src/db/client.js';
import { publishedEventsCatalog } from '../src/db/schema.js';
import { gtm_query_catalog, queryFilteredCatalog } from '../src/catalog/query.js';

const alias = `query-test-${Math.random()}`;

beforeAll(async () => {
  await db.insert(publishedEventsCatalog).values([
    {
      id: 'q1',
      propertyAlias: alias,
      eventName: 'generate_lead',
      tagName: 'GA4 - generate_lead',
      triggerName: 'Click CTA',
      triggerCondition: 'CLICK',
      parameters: [],
      status: 'active',
      containerVersionId: 'v1',
      publishedAt: new Date('2026-01-10'),
      approvedBy: 'a',
    },
    {
      id: 'q2',
      propertyAlias: alias,
      eventName: 'purchase_completed',
      tagName: 'GA4 - purchase',
      triggerName: 'Click Comprar',
      triggerCondition: 'CLICK',
      parameters: [{ name: 'currency', source: 'USD', type: 'string' }],
      status: 'active',
      containerVersionId: 'v2',
      publishedAt: new Date('2026-02-20'),
      approvedBy: 'a',
    },
    {
      id: 'q3',
      propertyAlias: alias,
      eventName: 'add_to_cart',
      tagName: 'GA4 - add_to_cart',
      triggerName: 'Click Agregar',
      triggerCondition: 'CLICK',
      parameters: [
        { name: 'item_id', source: 'sku-1', type: 'string', description: 'ID del producto agregado al carrito.' },
      ],
      status: 'active',
      containerVersionId: 'v3',
      publishedAt: new Date('2026-03-01'),
      approvedBy: 'a',
    },
  ]);
});

describe('queryFilteredCatalog', () => {
  it('filtra por rango de fecha (sinceDate/untilDate) inclusive', async () => {
    const rows = await queryFilteredCatalog({ propertyAlias: alias, sinceDate: '2026-02-01', untilDate: '2026-02-28' });

    expect(rows.map((r) => r.eventName)).toEqual(['purchase_completed']);
  });

  it('untilDate incluye TODO el día final, no solo su medianoche', async () => {
    // `new Date('2026-03-15')` es medianoche UTC: con eso, todo lo publicado
    // ese día después de las 00:00 quedaba afuera del rango que el usuario veía
    // en la UI (hallazgo de auditoría 2026-09-18). Alias propio para no alterar
    // el orden de las filas que asumen los demás tests de este archivo.
    const aliasPropio = `query-tarde-${Math.random()}`;
    await db.insert(publishedEventsCatalog).values({
      id: `q-tarde-${Math.random()}`,
      propertyAlias: aliasPropio,
      eventName: 'evento_de_la_tarde',
      tagName: 'GA4 - evento_de_la_tarde',
      triggerName: 'Click Tarde',
      triggerCondition: 'CLICK',
      parameters: [],
      status: 'active',
      containerVersionId: 'v-tarde',
      publishedAt: new Date('2026-03-15T18:30:00Z'),
      approvedBy: 'a',
    });

    const rows = await queryFilteredCatalog({
      propertyAlias: aliasPropio,
      sinceDate: '2026-03-15',
      untilDate: '2026-03-15',
    });

    expect(rows.map((r) => r.eventName)).toEqual(['evento_de_la_tarde']);
  });

  it('busca por substring de eventName, sin importar mayúsculas/minúsculas', async () => {
    const rows = await queryFilteredCatalog({ propertyAlias: alias, search: 'LEAD' });

    expect(rows.map((r) => r.eventName)).toEqual(['generate_lead']);
  });

  it('sin filtros de propiedad, devuelve entre propiedades (vista cross-propiedad)', async () => {
    const rows = await queryFilteredCatalog({ search: 'purchase_completed' });

    expect(rows.some((r) => r.propertyAlias === alias)).toBe(true);
  });

  it('ordena por publishedAt descendente', async () => {
    const rows = await queryFilteredCatalog({ propertyAlias: alias });

    expect(rows[0].eventName).toBe('add_to_cart');
    expect(rows[1].eventName).toBe('purchase_completed');
    expect(rows[2].eventName).toBe('generate_lead');
  });

  it('missingDescription: solo filas con al menos un parámetro sin description (sentinel "Sin descripción" del selector de Estado)', async () => {
    const rows = await queryFilteredCatalog({ propertyAlias: alias, missingDescription: true });

    // q2 tiene un parámetro sin description → matchea. q1 no tiene ningún parámetro (nada que describir,
    // el ícono ⓘ ni aparece) y q3 ya tiene description en su único parámetro → ninguno de los dos matchea.
    expect(rows.map((r) => r.eventName)).toEqual(['purchase_completed']);
  });
});

describe('gtm_query_catalog', () => {
  it('devuelve las mismas filas que queryFilteredCatalog — REQUIREMENTS.md 1.4/16.7, el chat las lee para responder sin generar un archivo', async () => {
    const viaExport = await gtm_query_catalog({ propertyAlias: alias });
    const viaQuery = await queryFilteredCatalog({ propertyAlias: alias });

    expect(viaExport).toEqual(viaQuery);
  });
});
