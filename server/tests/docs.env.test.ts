import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const root = new URL('../../', import.meta.url);

it('docs/DEVELOPMENT.md nombra cada variable de entorno que lee el servidor', () => {
  const source = readdirSync(new URL('server/src/', root), { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.ts'))
    .map((name) => readFileSync(new URL(`server/src/${name.replaceAll('\\', '/')}`, root), 'utf8'))
    .join('\n');
  const used = new Set(
    [...source.matchAll(/process\.env\.((?:QA|GTM_AGENT|PLAYWRIGHT|STAPE)_\w+)/g)].map(([, name]) => name!)
  );
  expect(used.size).toBeGreaterThan(0);
  const guide = readFileSync(new URL('docs/DEVELOPMENT.md', root), 'utf8');
  expect([...used].filter((name) => !guide.includes(`\`${name}\``))).toEqual([]);
});
