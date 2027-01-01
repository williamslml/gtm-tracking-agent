import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createServer, INSTRUCTIONS } from '../src/mcp/server.js';
import { connect } from './helpers/client.js';

const api = readFileSync(new URL('../../docs/API.md', import.meta.url), 'utf8');
const LETTER = { read: 'L', local: 'P', write: 'G', delete: 'B' } as const;
const byName = <T extends { name: string }>(rows: T[]) => rows.sort((a, b) => a.name.localeCompare(b.name));

const documented = [...api.matchAll(/^\| `((?:gtm|browser)_\w+)\(([^)]*)\)` \| ([LPGB])( D)? \|/gm)].map(
  ([, name, parameters, type, dialog]) => ({
    name: name!,
    parameters: parameters!
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
      .sort(),
    type,
    dialog: Boolean(dialog),
  })
);

/** Herramientas cuyo código abre un diálogo. */
const withDialog = new Set(
  readdirSync(new URL('../src/mcp/register/', import.meta.url)).flatMap((file) =>
    readFileSync(new URL(`../src/mcp/register/${file}`, import.meta.url), 'utf8')
      .split(/\n {2}tool\('/)
      .slice(1)
      .filter((block) => /\bask(?:ToOpen)?\(|confirmSites\(.*, styles\)|=> connect\(/.test(block))
      .map((block) => block.slice(0, block.indexOf("'")))
  )
);

describe('contrato de las herramientas', () => {
  const { tools } = createServer();

  it('docs/API.md y el código tienen las mismas herramientas, parámetros, permisos y diálogos', () => {
    const real = tools.map(({ name, parameters, access }) => ({
      name,
      parameters: parameters.map((item) => (item.optional ? `${item.name}?` : item.name)).sort(),
      type: LETTER[access],
      dialog: withDialog.has(name),
    }));
    expect(byName(documented)).toEqual(byName(real));
  });

  it('lo que escribe o quita algo guardado no se anuncia como lectura inofensiva', async () => {
    const { client } = await connect();
    const listed = new Map((await client.listTools()).tools.map((tool) => [tool.name, tool.annotations]));
    for (const name of ['gtm_set_monitored_events', 'gtm_sync_agent_folder'])
      expect(listed.get(name), name).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(listed.get('gtm_audit_container')).toMatchObject({ readOnlyHint: false });
    for (const { name, access, parameters } of tools)
      if (parameters.some((item) => item.name === 'saveReport')) expect(access, name).not.toBe('read');
  });

  it('publicar tiene una sola herramienta, con diálogo, y no hay otra para revertir', () => {
    expect(tools.map((tool) => tool.name).filter((name) => /publish(?!ed)|rollback|set_latest/.test(name))).toEqual([
      'gtm_explain_rollback',
      'gtm_publish_version',
    ]);
    expect(withDialog.has('gtm_publish_version')).toBe(true);
  });

  it('las instrucciones del servidor nombran el camino para publicar y no lo niegan', () => {
    expect(INSTRUCTIONS).toContain('gtm_publish_version');
    expect(INSTRUCTIONS).not.toMatch(/nada de este servidor|web de GTM/i);
  });

  it('el nombre completo cabe en los 128 caracteres que admite Claude Code', () => {
    for (const { name } of tools) expect(`mcp__plugin_gtm-tracking_gtm__${name}`.length, name).toBeLessThanOrEqual(128);
  });
});
