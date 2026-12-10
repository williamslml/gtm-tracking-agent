/**
 * Snapshot puntual,
 * no sincronizado. No hay librería de xlsx elegida en TECH_STACK.md; se usa
 * exceljs, documentado como gap en src/catalog/export.ts.
 */
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { db } from '../src/db/client.js';
import { publishedEventsCatalog } from '../src/db/schema.js';
import { exportsDirFor, gtm_export_catalog } from '../src/catalog/export.js';

const OWNER = 'persona-export';

const EXPORTS_DIR = join(process.cwd(), 'exports');
const alias = `export-test-${Math.random()}`;

beforeAll(async () => {
  await db.insert(publishedEventsCatalog).values([
    {
      id: 'e1',
      propertyAlias: alias,
      eventName: 'generate_lead',
      tagName: 'GA4 - generate_lead',
      triggerName: 'Click CTA',
      triggerCondition: 'CLICK',
      parameters: [{ name: 'monto', type: 'number' }],
      status: 'active',
      containerVersionId: 'v1',
      publishedAt: new Date('2026-08-20'),
      approvedBy: 'maria@ejemplo.com',
    },
    {
      id: 'e2',
      propertyAlias: alias,
      eventName: 'evento_viejo',
      tagName: 'GA4 - evento_viejo',
      triggerName: 'Click X',
      triggerCondition: 'CLICK',
      parameters: [],
      status: 'rolled_back',
      containerVersionId: 'v0',
      publishedAt: new Date('2026-08-10'),
      approvedBy: 'maria@ejemplo.com',
    },
  ]);
});

afterAll(async () => {
  await rm(EXPORTS_DIR, { recursive: true, force: true });
});

describe('gtm_export_catalog', () => {
  it('exporta a csv solo lo que matchea los filtros', async () => {
    const { fileUrl } = await gtm_export_catalog({ propertyAlias: alias, status: 'active', ownerId: OWNER }, 'csv');

    expect(fileUrl).toMatch(/^\/exports\/.*\.csv$/);
    const content = await readFile(join(exportsDirFor(OWNER), fileUrl.split('/').pop()!), 'utf-8');
    expect(content).toContain('generate_lead');
    expect(content).not.toContain('evento_viejo');
  });

  it('exporta a csv con todas las filas de la propiedad, sin filtro de status', async () => {
    const { fileUrl } = await gtm_export_catalog({ propertyAlias: alias, ownerId: OWNER }, 'csv');

    const content = await readFile(join(exportsDirFor(OWNER), fileUrl.split('/').pop()!), 'utf-8');
    expect(content).toContain('generate_lead');
    expect(content).toContain('evento_viejo');
  });

  it('exporta a xlsx generando un archivo real y no vacío', async () => {
    const { fileUrl } = await gtm_export_catalog({ propertyAlias: alias, ownerId: OWNER }, 'xlsx');

    const buffer = await readFile(join(exportsDirFor(OWNER), fileUrl.split('/').pop()!));
    expect(buffer.byteLength).toBeGreaterThan(0);
  });

  it('sin dueño no genera ningún archivo', async () => {
    await expect(gtm_export_catalog({ propertyAlias: alias }, 'csv')).rejects.toThrow();
  });
});

describe('csvEscape', () => {
  it('neutraliza las celdas que una planilla abriría como fórmula', async () => {
    const { csvEscape } = await import('../src/catalog/export.js');
    expect(csvEscape('=HYPERLINK("http://x")')).toBe('"\'=HYPERLINK(""http://x"")"');
    expect(csvEscape('+1')).toBe("'+1");
    expect(csvEscape('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvEscape('compra')).toBe('compra');
  });
});
