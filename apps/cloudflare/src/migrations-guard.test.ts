import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import allowlist from './migrations-allowlist.json';
import { findDestructive, unapprovedFindings, type Allowlist } from './testing/migration-guard.js';

const DIRECTORY = new URL('../migrations/', import.meta.url);
const files = readdirSync(DIRECTORY).filter((name) => name.endsWith('.sql')).sort();
const read = (name: string) => readFileSync(new URL(name, DIRECTORY), 'utf8');
const exceptions = allowlist as Allowlist;

describe('migraciones aditivas', () => {
  it.each(files)('%s no borra ni renombra nada (o la excepción está justificada)', (name) => {
    const pending = unapprovedFindings(name, read(name), exceptions);
    expect(pending, `SQL destructivo sin excepción en ${name}. Si es indispensable, justifícalo en src/migrations-allowlist.json (ver migrations/README.md).`).toEqual([]);
  });

  it('cada excepción apunta a una migración real, tiene motivo y sigue haciendo falta', () => {
    for (const [name, entry] of Object.entries(exceptions)) {
      expect(files, `${name} no existe: borra la excepción`).toContain(name);
      expect(entry.reason.trim().length, `${name} necesita un motivo`).toBeGreaterThan(20);
      expect(entry.allow.length).toBeGreaterThan(0);
      const findings = findDestructive(read(name));
      for (const fragment of entry.allow) {
        expect(findings.some((finding) => finding.text.includes(fragment)), `La excepción «${fragment}» de ${name} ya no coincide con nada`).toBe(true);
      }
    }
  });
});

describe('detector de SQL destructivo', () => {
  it.each([
    ['DROP TABLE viejo;', 'DROP'],
    ['ALTER TABLE members DROP COLUMN note;', 'ALTER ... DROP'],
    ['alter table members rename to people;', 'RENAME'],
    ['ALTER TABLE members RENAME COLUMN a TO b;', 'RENAME'],
    ['DELETE FROM members;', 'DELETE FROM'],
    ['drop index if exists x;', 'DROP'],
    ['PRAGMA writable_schema = 1;', 'writable_schema'],
  ])('detecta %s', (sql, rule) => {
    expect(findDestructive(sql).map((item) => item.rule)).toContain(rule);
  });

  it.each([
    'CREATE TABLE nueva (id INTEGER PRIMARY KEY);',
    'ALTER TABLE members ADD COLUMN note TEXT;',
    'CREATE INDEX idx ON members(email);',
    'INSERT INTO t (a) VALUES (1);',
    '-- DROP TABLE en un comentario\nCREATE TABLE a (id INTEGER);',
    '/* DELETE FROM x */ CREATE TABLE b (id INTEGER);',
  ])('no marca %s', (sql) => {
    expect(findDestructive(sql)).toEqual([]);
  });

  it('una excepción solo cubre el fragmento declarado', () => {
    const sql = 'DELETE FROM sync_changes WHERE a = 1; DELETE FROM members;';
    const list: Allowlist = { '0099_x.sql': { reason: 'Limpieza de datos de sincronización de una migración de datos.', allow: ['DELETE FROM sync_changes'] } };
    expect(unapprovedFindings('0099_x.sql', sql, list).map((item) => item.text)).toEqual(['DELETE FROM members']);
    expect(unapprovedFindings('0100_y.sql', sql, list)).toHaveLength(2);
  });
});
