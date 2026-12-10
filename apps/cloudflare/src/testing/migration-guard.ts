/**
 * Detector de SQL destructivo en migraciones. Una migración que borra o renombra
 * rompe al Worker de la versión anterior, que sigue publicado mientras se actualiza
 * (ver `migrations/README.md`). Lo usa `migrations-guard.test.ts`.
 */

export type Finding = { rule: string; text: string };

const RULES: Array<{ rule: string; pattern: RegExp }> = [
  { rule: 'DROP', pattern: /\bDROP\s+(?:TABLE|COLUMN|INDEX|VIEW|TRIGGER)\b[^;]*/gi },
  { rule: 'ALTER ... DROP', pattern: /\bALTER\s+TABLE\b[^;]*?\bDROP\b[^;]*/gi },
  { rule: 'RENAME', pattern: /\bRENAME\b[^;]*/gi },
  { rule: 'DELETE FROM', pattern: /\bDELETE\s+FROM\b[^;]*/gi },
  { rule: 'TRUNCATE', pattern: /\bTRUNCATE\b[^;]*/gi },
  { rule: 'writable_schema', pattern: /\bPRAGMA\s+writable_schema\b[^;]*/gi },
];

export function stripSqlComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');
}

/** Sentencias destructivas de un archivo, sin comentarios y con los espacios normalizados. */
export function findDestructive(sql: string): Finding[] {
  const clean = stripSqlComments(sql);
  const found: Finding[] = [];
  for (const { rule, pattern } of RULES) {
    for (const match of clean.matchAll(pattern)) found.push({ rule, text: match[0].replace(/\s+/g, ' ').trim().slice(0, 160) });
  }
  return found;
}

/** Excepción justificada: `allow` son fragmentos del texto de cada sentencia permitida. */
export type AllowEntry = { reason: string; allow: string[] };
export type Allowlist = Record<string, AllowEntry>;

/** Hallazgos de un archivo que la lista de excepciones no cubre. */
export function unapprovedFindings(file: string, sql: string, allowlist: Allowlist): Finding[] {
  const entry = allowlist[file];
  return findDestructive(sql).filter((finding) => !entry?.allow.some((fragment) => finding.text.includes(fragment)));
}
