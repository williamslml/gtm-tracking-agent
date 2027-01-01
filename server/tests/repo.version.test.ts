import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { isNewer, versionProblem } from '../../scripts/check-version.mjs';

let root: string;
const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=p', '-c', 'user.email=p@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd: root,
    stdio: 'ignore',
  });
function write(path: string, text: string) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}
const version = (value: string) => write('plugin/.claude-plugin/plugin.json', JSON.stringify({ version: value }));
function commit() {
  git('add', '-A');
  git('commit', '-m', 'x');
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'gtm-version-'));
  git('init', '-b', 'main');
  version('2.4.0');
  write('plugin/skills/uno/SKILL.md', 'a');
  commit();
  git('switch', '-c', 'rama');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it('falla si cambia lo que se instala sin subir la versión, con commit o sin él', () => {
  expect(versionProblem(root)).toBeNull();
  write('plugin/skills/dos/SKILL.md', 'b');
  expect(versionProblem(root)).toContain('sigue en 2.4.0');
  commit();
  expect(versionProblem(root)).toContain('sigue en 2.4.0');
  version('2.5.0');
  expect(versionProblem(root)).toBeNull();
});

it('no pide subirla por las evals ni por lo que no se instala', () => {
  write('plugin/evals/uno/prompt.md', 'b');
  write('docs/uno.md', 'b');
  commit();
  expect(versionProblem(root)).toBeNull();
});

it('en la principal compara con lo que había antes de integrar', () => {
  write('plugin/skills/uno/SKILL.md', 'b');
  commit();
  git('switch', 'main');
  git('merge', '--no-ff', '-m', 'une', 'rama');
  expect(versionProblem(root)).toContain('sigue en 2.4.0');
});

it('sin la principal o sin historial dice que no comparó, sin darlo por bueno', () => {
  git('branch', '-m', 'main', 'otra');
  expect(versionProblem(root)).toBeUndefined();
  git('branch', '-m', 'otra', 'main');
  const copy = join(root, 'copia');
  write('plugin/skills/uno/SKILL.md', 'b');
  commit();
  git('clone', '--depth', '1', '--branch', 'rama', pathToFileURL(root).href, copy);
  expect(versionProblem(copy)).toBeUndefined();
});

it('en la principal, con el commit anterior, revisa todo lo que se subió junto', () => {
  git('switch', 'main');
  const previous = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  version('2.5.0');
  commit();
  write('plugin/skills/uno/SKILL.md', 'b');
  commit();
  expect(versionProblem(root)).toContain('sigue en 2.5.0');
  expect(versionProblem(root, previous)).toBeNull();
});

it('compara números y no textos', () => {
  expect(isNewer('2.10.0', '2.9.9')).toBe(true);
  expect(isNewer('2.4.0', '2.4.0')).toBe(false);
  expect(isNewer('2.3.9', '2.4.0')).toBe(false);
});
