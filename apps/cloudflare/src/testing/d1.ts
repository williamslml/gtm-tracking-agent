/**
 * D1 en memoria para pruebas: ejecuta las migraciones reales sobre SQLite, así
 * las consultas, restricciones y disparadores se comprueban de verdad.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

type SqlValue = string | number | null | Uint8Array;
type Row = Record<string, unknown>;
type SqliteStatement = {
  get: (...params: SqlValue[]) => Row | undefined;
  all: (...params: SqlValue[]) => Row[];
  run: (...params: SqlValue[]) => { changes: number | bigint };
};
type Sqlite = { exec: (sql: string) => void; prepare: (sql: string) => SqliteStatement; close: () => void };

// `require` evita que el empaquetador de pruebas intente resolver el módulo nativo.
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as { DatabaseSync: new (path: string) => Sqlite };

const MIGRATIONS = new URL('../../migrations/', import.meta.url);

class TestStatement {
  constructor(private readonly db: Sqlite, readonly sql: string, private readonly params: SqlValue[] = []) {}

  bind(...params: SqlValue[]): TestStatement {
    if (params.some((value) => value === undefined)) throw new Error('D1 no admite valores undefined');
    return new TestStatement(this.db, this.sql, params);
  }

  async first<T>(): Promise<T | null> {
    const row = this.db.prepare(this.sql).get(...this.params);
    return row ? ({ ...row } as T) : null;
  }

  async all<T>(): Promise<{ results: T[]; success: true; meta: { changes: number } }> {
    const results = this.db.prepare(this.sql).all(...this.params).map((row) => ({ ...row }) as T);
    return { results, success: true, meta: { changes: 0 } };
  }

  async run(): Promise<{ success: true; meta: { changes: number } }> {
    return this.execute();
  }

  execute(): { success: true; results: Row[]; meta: { changes: number } } {
    const statement = this.db.prepare(this.sql);
    if (/^\s*(SELECT|WITH)\b/i.test(this.sql)) {
      return { success: true, results: statement.all(...this.params), meta: { changes: 0 } };
    }
    return { success: true, results: [], meta: { changes: Number(statement.run(...this.params).changes) } };
  }
}

/** `upTo`: aplica solo las migraciones con número menor o igual (esquema de una versión anterior). */
export function createTestD1(options: { upTo?: number } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  for (const file of readdirSync(MIGRATIONS).filter((name) => name.endsWith('.sql') && Number(name.slice(0, 4)) <= (options.upTo ?? Infinity)).sort()) {
    sqlite.exec(readFileSync(new URL(file, MIGRATIONS), 'utf8'));
  }

  const database = {
    prepare: (sql: string) => new TestStatement(sqlite, sql),
    // D1 ejecuta cada lote dentro de una transacción.
    async batch(statements: TestStatement[]) {
      sqlite.exec('BEGIN');
      try {
        const results = statements.map((statement) => statement.execute());
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };

  return {
    db: database as unknown as D1Database,
    rows: <T = Row>(sql: string, ...params: SqlValue[]): T[] => sqlite.prepare(sql).all(...params).map((row) => ({ ...row }) as T),
    exec: (sql: string, ...params: SqlValue[]) => { sqlite.prepare(sql).run(...params); },
    close: () => sqlite.close(),
  };
}
