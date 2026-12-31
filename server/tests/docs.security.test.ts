import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createServer } from '../src/mcp/server.js';

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const names = (text: string) =>
  new Set([...text.matchAll(/(?:\b|gtm__)((?:gtm|browser)_[a-z]\w+)/g)].map(([, name]) => name!));

it('docs/SECURITY.md nombra exactamente las herramientas que ningún comando preaprueba', () => {
  const preapproved = names(
    readdirSync(new URL('../../plugin/skills/', import.meta.url))
      .map((skill) => /^allowed-tools: (.+)$/m.exec(read(`plugin/skills/${skill}/SKILL.md`))?.[1] ?? '')
      .join('\n')
  );
  expect(preapproved.size).toBeGreaterThan(0);
  const table = /Se sigue preguntando[\s\S]*?(\n\|[\s\S]*?)\n\n/.exec(read('docs/SECURITY.md'))![1]!;
  const documented = names(table.replace(/\([^)]*\)/g, ''));
  const asked = createServer()
    .tools.map(({ name }) => name)
    .filter((name) => !preapproved.has(name));
  expect([...documented].sort()).toEqual(asked.sort());
});
