import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (path: string) => readFileSync(join(root, path), 'utf8');
const description = (text: string) => /^description: (.+)$/m.exec(text)?.[1];

describe('instrucciones para los asistentes', () => {
  it('AGENTS.md es la única fuente y CLAUDE.md la importa con las tres reglas', () => {
    const imports = [...read('CLAUDE.md').matchAll(/^@(.+)$/gm)].map(([, path]) => path!);
    expect(imports).toEqual([
      'AGENTS.md',
      '.claude/rules/security.md',
      '.claude/rules/context-economy.md',
      '.claude/rules/edicion-segura.md',
    ]);
    for (const path of imports) expect(existsSync(join(root, path)), path).toBe(true);
    // Codex no resuelve los imports con @: necesita enlaces normales.
    const agents = read('AGENTS.md');
    expect(agents).not.toMatch(/^@/m);
    for (const rule of imports.slice(1)) expect(agents).toContain(`(${rule})`);
    expect(read('CLAUDE.md')).not.toContain('## ');
  });

  it('cada skill de .agents remite a la del repositorio, con la misma descripción', () => {
    const folder = '.agents/skills';
    const names = readdirSync(join(root, folder));
    expect(names).toEqual(expect.arrayContaining(['add-mcp-tool', 'audit-project']));
    for (const name of names) {
      const path = `${folder}/${name}/SKILL.md`;
      const text = read(path);
      expect(text).toMatch(new RegExp(`^name: ${name}$`, 'm'));
      const target = /\]\((.+\.md)\)/.exec(text)?.[1];
      const source = readFileSync(join(root, dirname(path), target!), 'utf8');
      expect(description(text), name).toBe(description(source));
    }
  });
});
