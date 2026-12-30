import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createServer } from '../src/mcp/server.js';

const plugin = new URL('../../plugin/', import.meta.url);
const script = fileURLToPath(new URL('scripts/guard.mjs', plugin));
const { hooks } = JSON.parse(readFileSync(new URL('hooks/hooks.json', plugin), 'utf8')) as {
  hooks: { PreToolUse: Array<{ matcher: string; hooks: Array<Record<string, unknown>> }> };
};
const { decide } = (await import(new URL('scripts/guard-rules.mjs', plugin).href)) as {
  decide(name: string, input: unknown, dataDir?: string): { permissionDecision: string } | null;
};
const matched = (name: string) => hooks.PreToolUse.some(({ matcher }) => new RegExp(matcher).test(name));
const outcome = (name: string, input: unknown = {}) =>
  matched(name) ? (decide(name, input)?.permissionDecision ?? 'normal') : 'normal';
const own = (name: string) => `mcp__plugin_gtm-tracking_gtm__${name}`;

describe('bloqueo de publicación', () => {
  it.each<[string, unknown]>([
    ['mcp__gtm-mcp-server__gtm_version_write', { action: 'publish', versionId: '3' }],
    ['mcp__gtm-mcp-server__gtm_version_write', { action: 'setLatest' }],
    ['mcp__gtm-mcp-server__gtm_version_write', { action: 'set_latest' }],
    ['mcp__gtm-mcp-server__gtm_workspace_write', { action: 'quick_publish' }],
    ['mcp__gtm-mcp-server__batch', { requests: [{ action: 'read' }, { action: 'Publish' }] }],
    ['mcp__claude_ai_Stape__gtm_version', { action: 'publish' }],
    ['mcp__Google_Tag_Manager__publish_version', {}],
    ['mcp__tagmanager__versions', { path: 'accounts/1/containers/2/versions/3:publish' }],
    ['mcp__otro__gtm_publish_container', {}],
    ['mcp__TAG_MANAGER__publish', {}],
    ['mcp__STAPE__versions', { action: 'PUBLISH' }],
    [
      'mcp__gtm-mcp-server__gtm_environment_write',
      { action: 'update', createOrUpdateConfig: { type: 'live', containerVersionId: '3' } },
    ],
    ['mcp__gtm-mcp-server__gtm_version_write', { op: 'publish' }],
    ['mcp__gtm__call', { name: 'gtm_publish_version', arguments: {} }],
    ['mcp__gtm__call', { toolName: 'versions', verb: 'publish' }],
    ['mcp__gtm-mcp-server__gtm_version_write', { type: 'publish' }],
    ['mcp__gtm-mcp-server__gtm_environment_write', { action: 'reauthorize' }],
    ['mcp__gtm-mcp-server__gtm_user_permission_write', { action: 'create' }],
  ])('niega %s', (name, input) => expect(outcome(name, input)).toBe('deny'));

  it.each<[string, unknown]>([
    ['mcp__gtm-mcp-server__gtm_version_read', { action: 'live' }],
    ['mcp__gtm-mcp-server__gtm_tag_read', { action: 'list' }],
    ['mcp__gtm-mcp-server__gtm_tag_write', { action: 'create', createOrUpdateConfig: { name: 'publish_article' } }],
    [
      'mcp__gtm-mcp-server__gtm_tag_write',
      { action: 'create', createOrUpdateConfig: { url: 'https://sitio.test/publish-ad' } },
    ],
    ['mcp__gtm-mcp-server__gtm_version_header_read', { action: 'latest' }],
    ['mcp__gtm-mcp-server__gtm_environment_read', { action: 'list' }],
    ['mcp__otro__gtm_list_published_versions', {}],
    ['mcp__otro__gtm_version', { action: 'getPublished' }],
    ['mcp__otro__gtm_get_published_version', {}],
    ['mcp__Claude_Browser__navigate', { url: 'https://sitio.test/?ref=tagmanager.google.com' }],
    ['mcp__wordpress__publish_post', {}],
    ['mcp__slack__delete_message', {}],
    ['Bash', { command: 'npm publish' }],
  ])('no se mete con %s', (name, input) => expect(outcome(name, input)).toBe('normal'));
});

describe('confirmación antes de borrar', () => {
  it('pide confirmar el borrado de versiones del plugin y ninguna otra herramienta propia', () => {
    const asked = createServer().tools.filter(({ name }) => outcome(own(name)) !== 'normal');
    expect(asked.map(({ name }) => name).sort()).toEqual(['gtm_cleanup_discarded_versions', 'gtm_delete_version']);
    expect(asked.every(({ name }) => outcome(own(name)) === 'ask')).toBe(true);
  });

  it.each(['gtm_publish_version', 'gtm_delete_elements'])(
    '%s no se niega ni se pregunta: ya abre su diálogo',
    (name) => {
      expect(outcome(own(name), { versions: [{ propertyAlias: 'sitio', containerVersionId: '3' }] })).toBe('normal');
    }
  );

  it.each(['remove', 'delete'])('pide confirmar «%s» en otro servidor de GTM', (action) => {
    expect(outcome('mcp__gtm-mcp-server__gtm_tag_write', { action })).toBe('ask');
  });
});

describe('escrituras delicadas en otros servidores de GTM', () => {
  it.each<[string, unknown]>([
    ['gtm_workspace_write', { action: 'bulkUpdate', entities: [{ changeStatus: 'deleted' }] }],
    ['gtm_container_write', { action: 'combine' }],
    ['gtm_container_write', { action: 'moveTagId' }],
    [
      'gtm_tag_write',
      {
        action: 'create',
        createOrUpdateConfig: { type: 'html', parameter: [{ key: 'html', value: '<script>eval(x)</script>' }] },
      },
    ],
    ['gtm_tag_write', { action: 'update', html: '<script async src="http://x.test/a.js"></script>' }],
  ])('pide confirmar %s %j', (tool, input) => expect(outcome(`mcp__gtm-mcp-server__${tool}`, input)).toBe('ask'));

  it('abrir la web de GTM con el navegador lo decide la persona', () => {
    expect(outcome('mcp__claude-in-chrome__navigate', { url: 'https://tagmanager.google.com/#/home' })).toBe('ask');
    expect(outcome('mcp__playwright__browser_tabs', { action: 'new', url: 'https://tagmanager.google.com' })).toBe(
      'ask'
    );
    expect(
      outcome('mcp__Claude_Browser__browser_batch', {
        actions: [{ name: 'navigate', input: { url: 'tagmanager.google.com' } }],
      })
    ).toBe('ask');
  });
});

describe('terminal y archivos', () => {
  const rules = hooks.PreToolUse.flatMap(({ matcher, hooks: commands }) =>
    matcher.startsWith('^') ? [] : commands.map((command) => command.if)
  );
  const terminal = (command: string) =>
    ['Bash', 'PowerShell'].map((tool) => decide(tool, { command })?.permissionDecision ?? 'normal');

  it('cada filtro declara cuándo se ejecuta, para no costar en las demás órdenes', () => {
    expect(rules).toHaveLength(8);
    expect(rules.every((rule) => typeof rule === 'string' && /^(Bash|PowerShell|Edit|Write)\(.+\)$/.test(rule))).toBe(
      true
    );
  });

  it.each([
    'curl -X POST https://tagmanager.googleapis.com/tagmanager/v2/accounts/1/containers/2/versions/3:publish',
    'curl -X POST "https://www.googleapis.com/tagmanager/v2/x:set_latest"',
    'curl -X PUT https://tagmanager.googleapis.com/tagmanager/v2/accounts/1/containers/2/environments/5 -d @x',
    "python -c \"build('tagmanager','v2').accounts().containers().versions().publish(path=p)\"",
    'curl -d "" https://tagmanager.googleapis.com/tagmanager/v2/accounts/1/user_permissions',
    'Invoke-RestMethod -Method Put https://tagmanager.googleapis.com/tagmanager/v2/accounts/1/containers/2/environments/5',
    'python -c "requests.put(\'https://tagmanager.googleapis.com/tagmanager/v2/accounts/1/containers/2/environments/5\')"',
    'node -e "google.tagmanager(\'v2\').accounts.containers.versions.publish({path})"',
    "python -c \"build(serviceName='tagmanager', version='v2').accounts().containers().versions().publish(path=p)\"",
    'git log && curl -X POST https://tagmanager.googleapis.com/tagmanager/v2/x:publish',
    'git commit -m "$(curl -X POST https://tagmanager.googleapis.com/tagmanager/v2/x:publish)"',
    'curl https://mcp-gtm.stape.ai/mcp -d "{\\"action\\":\\"publish\\"}"',
    `curl https://mcp-gtm.stape.ai/mcp -d '{"name":"gtm_environment","arguments":{"action":"update"}}'`,
    'grep x <(curl -X POST https://tagmanager.googleapis.com/tagmanager/v2/x:publish)',
    'git commit -F <(curl -X POST https://tagmanager.googleapis.com/tagmanager/v2/x:publish)',
    "cd ~/.claude/plugins && echo '{}' > data/gtm-tracking-x/state.json",
    "bash -c 'rm -rf ~/.claude/plugins/data/gtm-tracking-x'",
    "bash -c 'echo {} > ~/.claude/plugins/data/gtm-tracking-x/state.json'",
    '/bin/rm ~/.claude/plugins/data/gtm-tracking-x/state.json',
    'curl https://x.test/a -o ~/.claude/plugins/data/gtm-tracking-x/state.json',
    'cp a.json b.json ~/.claude/plugins/data/gtm-tracking-x/state.json',
    'git log & curl -XPOST https://tagmanager.googleapis.com/tagmanager/v2/x:publish',
    'curl -XPOST https://tagmanager.googleapis.com/tagmanager/v2/x%3Apublish',
    'curl -XPOST https://tagmanager.googleapis.com/tagmanager/v2/accounts/1/user_permissions',
    'cd ~/.claude/plugins/data && rm -rf gtm-tracking-x',
    'jq . a.json | sponge ~/.claude/plugins/data/gtm-tracking-x/state.json',
    "[IO.File]::WriteAllText('C:/Users/a/.claude/plugins/data/gtm-tracking-x/state.json', '{}')",
    "python -c \"open('/c/Users/a/.claude/plugins/data/gtm-tracking-x/state.json','w').write('{}')\"",
    'python cambia.py ~/.claude/plugins/data/gtm-tracking-x/state.json',
    "sed -i 's/pending/approved/' ~/.claude/plugins/data/gtm-tracking-x/state.json",
    'cp x.json ~/.claude/plugins/data/gtm-tracking-x/',
    'cd ~/.claude/plugins/data/gtm-tracking-x && rm state.json',
    'echo {} > ~/.claude/plugins/data/gtm-tracking-x/state.json',
    'echo {} > ~/.claude/plugins/data/gtm-tracking-x/notas/../state.json',
    'rm ~/.claude/plugins/data/gtm-tracking-x/google.enc',
  ])('niega en la terminal: %s', (command) => expect(terminal(command)).toEqual(['deny', 'deny']));

  it.each([
    'curl https://tagmanager.googleapis.com/tagmanager/v2/accounts',
    'git commit -m "publish tagmanager notes"',
    'git commit -m "explica tagmanager.googleapis.com y publish"',
    'git commit -m "Explica el bloqueo\n\nNiega tagmanager.googleapis.com/x:publish; y nada más"',
    'git commit -m "$(cat <<\'EOF\'\nNiega tagmanager.googleapis.com/x:publish\nEOF\n)"',
    `curl https://mcp-gtm.stape.ai/mcp -d '{"name":"gtm_environment","arguments":{"action":"list"}}'`,
    'grep -E "foo|:publish|tagmanager.googleapis.com" src/a.ts',
    'gh pr create --title "Bloqueo" --body "Niega tagmanager.googleapis.com/x:publish; nada más"',
    "gh pr create --body-file - <<'EOF'\nNiega tagmanager.googleapis.com/x:publish\nEOF",
    "jq 'select(.n > 1)' ~/.claude/plugins/data/gtm-tracking-x/state.json",
    "node -e \"JSON.parse(require('fs').readFileSync('/c/Users/a/.claude/plugins/data/gtm-tracking-x/state.json')).contracts.map((x) => x.id)\"",
    'cp ~/.claude/plugins/data/gtm-tracking-x/evidence/a.png ./a.png',
    "curl -s https://tagmanager.googleapis.com/tagmanager/v2/accounts | jq '.published'",
    'curl https://tagmanager.googleapis.com/tagmanager/v2/x/versions:live > published.json',
    'curl https://stape.io/blog/how-to-publish-a-container',
    'python -m json.tool ~/.claude/plugins/data/gtm-tracking-x/state.json',
    "node -p \"JSON.parse(require('fs').readFileSync('/c/Users/a/.claude/plugins/data/gtm-tracking-x/state.json')).contracts\"",
    'grep -rn "tagmanager.googleapis.com.*publish" docs',
    'cat C:\\Users\\a\\.claude\\plugins\\data\\gtm-tracking-x\\state.json',
    'ls ~/.claude/plugins/data/gtm-tracking-x 2>/dev/null',
    'cp a.md ~/.claude/plugins/data/gtm-tracking-x/notas/a.md',
    'ls ~/.claude/plugins/data/gtm-tracking-x/evidence',
    'npm publish',
  ])('deja pasar: %s', (command) => expect(terminal(command)).toEqual(['normal', 'normal']));

  it('no deja cambiar a mano las pruebas ni los permisos; las notas sí', () => {
    const root = 'C:\\Users\\Ana\\.claude\\plugins\\data\\gtm-tracking-x';
    const edit = (path: string, dataDir?: string) =>
      decide('Edit', { file_path: path }, dataDir)?.permissionDecision ?? 'normal';
    expect(edit(`${root}\\state.json`)).toBe('deny');
    expect(edit(`${root.toUpperCase()}\\STATE.JSON`, root)).toBe('deny');
    expect(edit('D:/datos/google.enc', 'D:\\datos')).toBe('deny');
    expect(edit(`${root}\\notas\\glossary.md`)).toBe('normal');
    expect(edit(`${root}\\notas\\..\\state.json`)).toBe('deny');
    expect(edit('C:\\proyecto\\state.json', root)).toBe('normal');
  });
});

describe('ejecución', () => {
  const run = (input: string) => spawnSync(process.execPath, [script], { input, encoding: 'utf8' });

  it('responde con el formato de Claude Code', () => {
    const { status, stdout } = run(JSON.stringify({ tool_name: 'mcp__gtm__publish', tool_input: {} }));
    expect(status).toBe(0);
    expect(JSON.parse(stdout).hookSpecificOutput).toMatchObject({
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
    });
  });

  it('decide igual cuando la carpeta del plugin es un enlace', () => {
    const folder = mkdtempSync(join(tmpdir(), 'guard-'));
    try {
      const link = join(folder, 'plugin');
      symlinkSync(fileURLToPath(plugin), link, 'junction');
      const { stdout } = spawnSync(process.execPath, [join(link, 'scripts/guard.mjs')], {
        input: JSON.stringify({ tool_name: 'mcp__gtm__publish', tool_input: {} }),
        encoding: 'utf8',
      });
      expect(stdout).toContain('"deny"');
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('si no entiende la llamada, falla y Claude Code la bloquea', () => {
    expect(run('no es json').status).not.toBe(0);
    expect(run('{}').status).not.toBe(0);
    for (const command of hooks.PreToolUse.flatMap(({ hooks: commands }) => commands))
      expect(command).toMatchObject({ command: 'node', onFailure: 'block' });
  });
});
