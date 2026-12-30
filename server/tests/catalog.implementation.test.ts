import { readFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { saveImplementationReport, type ImplementationRow } from '../src/catalog/implementation.js';
import { registerTestProperty } from './helpers/fake-gtm.js';
import { ALIAS } from './helpers/release.js';

const rows: ImplementationRow[] = [
  { row: '1', event: 'button_click', status: 'created', detail: 'option iniciar | portada', tested: true },
  {
    row: '2',
    event: 'lead',
    status: 'missing',
    note: 'Pregunta a ana@ejemplo.com por https://ejemplo.com/a.png?token=abc123#x',
  },
];

describe('resumen de una implementación', () => {
  beforeEach(async () => {
    await registerTestProperty(ALIAS);
  });

  it('lo guarda en los informes del cliente, con las direcciones y los correos completos y sin credenciales', async () => {
    const { file } = await saveImplementationReport(ALIAS, 'eventos.xlsx', rows);
    const text = readFileSync(file, 'utf8');
    expect(basename(dirname(file))).toBe('reports');
    expect(basename(dirname(dirname(file)))).toBe('Cliente');
    expect(basename(file)).toMatch(/^implementation_.+\.md$/);
    expect(text).toContain('Archivo: eventos.xlsx');
    expect(text).toContain('- creada: 1');
    expect(text).toContain('option iniciar \\| portada');
    expect(text).toContain('falta un dato');
    expect(text).toContain('Pregunta a ana@ejemplo.com por https://ejemplo.com/a.png?token=[oculto]');
    expect(text).not.toContain('abc123');
  });

  it('una dirección conserva su consulta y su ancla', async () => {
    const { file } = await saveImplementationReport(ALIAS, 'eventos.xlsx', [
      { row: '3', event: 'view', status: 'created', detail: 'https://ejemplo.com/p?plan=oro#precios' },
    ]);
    expect(readFileSync(file, 'utf8')).toContain('https://ejemplo.com/p?plan=oro#precios');
  });

  it('lo escrito en el archivo no abre enlaces, imágenes ni HTML', async () => {
    const hostile = '<img src=x onerror=alert(1)> [v](javascript:x) ![p](https://malo.test/a.png)\n## Falsa';
    const { file } = await saveImplementationReport(ALIAS, hostile, [
      { row: hostile, event: hostile, status: 'created', detail: hostile, note: hostile },
    ]);
    const text = readFileSync(file, 'utf8');
    expect(text).not.toMatch(/<(?!br>)|\]\(|^##/m);
  });

  it('no reemplaza el resumen anterior del mismo día', async () => {
    const first = await saveImplementationReport(ALIAS, 'eventos.xlsx', rows);
    const second = await saveImplementationReport(ALIAS, 'eventos.xlsx', rows);
    expect(second.file).not.toBe(first.file);
  });

  it('no guarda nada de una propiedad que no existe', async () => {
    await expect(saveImplementationReport('Otra', 'eventos.xlsx', rows)).rejects.toThrow();
  });
});
