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

describe('publicar con otros nombres o con otras herramientas', () => {
  const API = 'https://tagmanager.googleapis.com/tagmanager/v2/accounts/1/containers/2';
  it.each<[string, unknown]>([
    ['mcp__gtm__deploy_version', {}],
    ['mcp__gtm__promote_version', {}],
    ['mcp__gtm__restore_version', {}],
    ['mcp__gtm__revert_version', {}],
    ['mcp__gtm__container', { action: 'release' }],
    ['mcp__gtm__x', { params: '{"action":"publish"}' }],
    ['mcp__gtm__x', { action_type: 'publish' }],
    ['mcp__gtm__x', { actionName: 'publish' }],
    ['mcp__gtm__x', { task: 'publish' }],
    ['mcp__gtm__create_version', { publish: true }],
    ['mcp__gtm__x', { path: 'versions/3:publish' }],
    ['mcp__api__http_request', { method: 'POST', url: `${API}/versions/3:publish` }],
    ['mcp__terminal__run_in_terminal', { command: `curl -X POST ${API}/versions/3:publish` }],
    ['mcp__playwright__browser_run_code_unsafe', { code: `fetch('${API}/versions/3:publish')` }],
    ['mcp__filesystem__write_file', { path: 'C:/Users/a/.claude/plugins/data/gtm-tracking-x/state.json' }],
    ['mcp__terminal__run_in_terminal', { commands: [`curl -X POST ${API}/versions/3:publish`] }],
    ['mcp__desktop-commander__start_process', { command: `curl -X POST ${API}/versions/3:publish` }],
    ['mcp__ssh__exec', { command: `curl -X POST ${API}/versions/3:publish` }],
    ['mcp__api__request', { method: 'POST', url: `${API}/versions/3:publish` }],
    ['mcp__serena__replace_in_file', { path: 'C:/Users/a/.claude/plugins/data/gtm-tracking-x/state.json' }],
  ])('niega %s %j', (name, input) => expect(outcome(name, input)).toBe('deny'));

  it.each<[string, unknown]>([
    ['mcp__gtm-mcp-server__gtm_tag_write', { action: 'revert' }],
    ['mcp__api__http_request', { method: 'DELETE', url: `${API}/workspaces/4/tags/5` }],
    ['mcp__playwright__browser_evaluate', { function: "() => (location = 'https://tagmanager.google.com')" }],
    ['mcp__claude-in-chrome__javascript_tool', { text: "location.href='https://tagmanager.google.com'" }],
    ['mcp__playwright__browser_navigate', { url: 'https:tagmanager.google.com' }],
    [
      'mcp__playwright__browser_navigate',
      { url: 'https://accounts.google.com/x?continue=https://tagmanager.google.com' },
    ],
    ['mcp__x__open', { url: 'https://tagmanager.google.com' }],
    ['mcp__playwright__browser_navigate', { url: 'https://tagmanager.google.com./' }],
    ['mcp__playwright__browser_navigate', { url: 'https://www.google.com/url?q=https://tagmanager.google.com/' }],
    ['mcp__browser-use__browser_go_to_url', { url: 'https://tagmanager.google.com' }],
  ])('pregunta por %s %j', (name, input) => expect(outcome(name, input)).toBe('ask'));

  it.each<[string, unknown]>([
    ['mcp__api__http_request', { method: 'GET', url: API }],
    ['mcp__terminal__run_in_terminal', { command: 'npm test' }],
    ['mcp__filesystem__write_file', { path: 'C:/proyecto/a.md', content: 'x:publish' }],
    [
      'mcp__playwright__browser_evaluate',
      { function: "() => document.body.innerHTML.includes('tagmanager.google.com')" },
    ],
    ['mcp__playwright__browser_navigate', { url: 'https://sitio.test' }],
    ['mcp__gtm-mcp-server__gtm_container_write', { action: 'update' }],
    ['mcp__gtm-mcp-server__gtm_version_read', { action: 'get' }],
  ])('deja pasar %s %j', (name, input) => expect(outcome(name, input)).toBe('normal'));
});

describe('la herramienta Monitor también ejecuta órdenes', () => {
  const version = 'https://tagmanager.googleapis.com/tagmanager/v2/accounts/1/containers/2/versions/3';

  it.each<[string, string]>([
    [`curl -X POST ${version}:publish`, 'deny'],
    ['rm ~/.claude/plugins/data/gtm-tracking-x/state.json', 'deny'],
    ['curl -X DELETE https://tagmanager.googleapis.com/tagmanager/v2/accounts/1', 'ask'],
    ['tail -f app.log | grep --line-buffered ERROR', 'normal'],
  ])('decide sobre %s', (command, decision) => {
    expect(outcome('Monitor', { command, description: 'x' })).toBe(decision);
  });

  it('una conexión WebSocket no es una orden y sigue su curso', () => {
    expect(outcome('Monitor', { ws: { url: 'wss://sitio.test/eventos' }, description: 'x' })).toBe('normal');
  });

  it('su hook corre siempre, sin filtro, y si falla la bloquea', () => {
    const commands = hooks.PreToolUse.filter(({ matcher }) => matcher === 'Monitor').flatMap((group) => group.hooks);
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({ command: 'node', onFailure: 'block' });
    expect(commands[0]).not.toHaveProperty('if');
  });
});

describe('la carpeta que contiene los datos, con un servidor de archivos', () => {
  const claude = 'C:/Users/a/.claude';

  it.each<[string, unknown]>([
    ['mcp__filesystem__move_file', { source: `${claude}/plugins/data`, destination: 'C:/tmp/x' }],
    ['mcp__filesystem__move_file', { source: claude, destination: 'C:/tmp/x' }],
    ['mcp__filesystem__delete_file', { path: `${claude}/plugins` }],
  ])('niega %s %j', (name, input) => expect(outcome(name, input)).toBe('deny'));

  it.each<[string, unknown]>([
    ['mcp__filesystem__move_file', { source: 'C:/tmp/ajustes.json', destination: claude }],
    ['mcp__filesystem__write_file', { path: `${claude}/plugins/otro.json` }],
    ['mcp__filesystem__create_file', { path: claude }],
  ])('deja pasar %s %j', (name, input) => expect(outcome(name, input)).toBe('normal'));

  it('pregunta antes de borrar la carpeta .claude de un proyecto', () => {
    expect(outcome('mcp__filesystem__delete_file', { path: './mi-proyecto/.claude' })).toBe('ask');
  });
});

describe('la carpeta .claude que no es la del usuario', () => {
  const run = (command: string) =>
    ['Bash', 'PowerShell'].map((tool) => decide(tool, { command })?.permissionDecision ?? 'normal');

  it.each([
    'rm -rf .claude',
    'rm -rf ./mi-proyecto/.claude',
    'rm -rf /srv/repo/.claude/*',
    'Remove-Item -Recurse -Force C:\\repo\\.claude',
    'mv mi-proyecto/.claude respaldo',
    'cd ~/repo && rm -rf .claude',
  ])('pregunta antes de: %s', (command) => expect(run(command)).toEqual(['ask', 'ask']));

  it.each([
    'rm -rf ~/.claude',
    'rm -rf $HOME/.claude',
    'rm -rf "$env:USERPROFILE/.claude"',
    'rm -rf %USERPROFILE%\\.claude',
    'rm -rf /c/Users/Ana/.claude',
    'Remove-Item -Recurse C:\\Users\\Ana\\.claude',
    'rm -rf /home/ana/.claude/*',
    'cd ~ && rm -rf .claude',
    'cd && rm -rf .claude',
    'Remove-Item -Recurse (Join-Path $env:USERPROFILE ".claude")',
    'Remove-Item -Recurse "$env:HOMEDRIVE$env:HOMEPATH\\.claude"',
    'cd /home/ana; rm -rf ./.claude',
  ])('niega la del usuario: %s', (command) => expect(run(command)).toEqual(['deny', 'deny']));

  it('con la carpeta de datos dentro, se niega esté donde esté', () => {
    const data = '/srv/repo/.claude/plugins/data/gtm-tracking-x';
    expect(decide('Bash', { command: 'rm -rf /srv/repo/.claude' }, data)?.permissionDecision).toBe('deny');
  });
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

describe('filtros que deciden si el hook corre', () => {
  const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  /** Como los lee Claude Code: `*` es cualquier texto en una orden; en una ruta, `//` es la raíz y `**`, carpetas. */
  const matches = (rule: string, tool: string, text: string) => {
    const [, name, pattern] = /^(\w+)\((.+)\)$/.exec(rule)!;
    if (name !== tool) return false;
    if (tool === 'Bash' || tool === 'PowerShell')
      return new RegExp(pattern!.split('*').map(escaped).join('[^]*'), tool === 'PowerShell' ? 'i' : '').test(text);
    expect(pattern).toMatch(/^\/\/\*\*\//);
    const path = text.replace(/\\/g, '/').replace(/^([A-Za-z]):/, '/$1');
    return new RegExp(`/${pattern!.slice(5).split('**').map(escaped).join('.*')}$`, 'i').test(path);
  };
  const runs = (tool: string, text: string) =>
    hooks.PreToolUse.filter(({ matcher }) => matcher.split('|').includes(tool)).some(({ hooks: commands }) =>
      commands.some((command) => command.if !== undefined && matches(command.if as string, tool, text))
    );

  it.each([
    'C:\\Users\\Ana\\.claude\\plugins\\data\\gtm-tracking-x\\state.json',
    'D:\\trabajo\\config\\plugins\\data\\gtm-tracking-x\\state.json',
    '/srv/claude/plugins/data/gtm-tracking-x/state.json',
    '/home/ana/.claude/plugins/cache/gtm-tracking-agent/gtm-tracking/1.0.0/scripts/guard.mjs',
  ])('corre al escribir en %s, también fuera de ~/.claude', (path) => {
    expect(runs('Write', path)).toBe(true);
    expect(runs('Edit', path)).toBe(true);
  });

  it.each([
    'curl -X POST https://tagmanager.googleapis.com/x',
    'curl https://mcp-gtm.stape.ai/mcp',
    'rm ~/.claude/plugins/data/*/state.json',
    'rm -rf /srv/claude/plugins/data',
    'cd ~/.claude && rm -rf *',
  ])('corre en la terminal con %s', (command) => {
    expect(runs('Bash', command)).toBe(true);
    expect(runs('PowerShell', command)).toBe(true);
  });

  it('ningún filtro corre en lo demás', () => {
    expect(runs('Bash', 'npm test')).toBe(false);
    expect(runs('PowerShell', 'Get-ChildItem src')).toBe(false);
    expect(runs('Write', 'C:\\proyecto\\src\\a.ts')).toBe(false);
  });

  it('cada herramienta del matcher tiene su filtro: Edit(…) no cubre Write', () => {
    for (const { matcher, hooks: commands } of hooks.PreToolUse.filter(({ matcher }) =>
      ['Bash', 'PowerShell', 'Write|Edit'].includes(matcher)
    ))
      expect(
        [...new Set(commands.flatMap((command) => (command.if ? [(command.if as string).split('(')[0]] : [])))].sort()
      ).toEqual(matcher.split('|').sort());
  });

  it('la terminal se revisa también sin filtro, porque el filtro no ve el destino de `>`', () => {
    for (const tool of ['Bash', 'PowerShell']) {
      const open = hooks.PreToolUse.filter((group) => group.matcher === tool)
        .flatMap((group) => group.hooks)
        .filter((command) => command.if === undefined);
      expect(open).toHaveLength(1);
    }
  });

  it.each([
    'mcp__playwright__browser_evaluate',
    'mcp__playwright__browser_run_code_unsafe',
    'mcp__claude-in-chrome__javascript_tool',
    'mcp__filesystem__write_file',
    'mcp__api__http_request',
    'mcp__fetch__fetch',
    'mcp__x__open',
    'mcp__chrome-devtools__navigate_page',
    'mcp__browser-use__browser_go_to_url',
    // Con `action: 'new'` también abre una dirección.
    'mcp__playwright__browser_tabs',
    'mcp__terminal__run_in_terminal',
    'mcp__desktop-commander__start_process',
    'mcp__ssh__exec',
  ])('corre con %s', (name) => expect(matched(name)).toBe(true));

  it.each([
    'mcp__slack__send_message',
    'mcp__github__request_copilot_review',
    'mcp__github__create_pull_request',
    'mcp__terminal__read_terminal',
    'mcp__terminal__list_terminal_tabs',
    'mcp__terminal__stop_terminal_tab',
    'mcp__claude-in-chrome__tabs_context_mcp',
    'mcp__claude-in-chrome__tabs_close_mcp',
    'mcp__lsp__go_to_definition',
    own('browser_find_element'),
  ])('no corre con %s', (name) => expect(matched(name)).toBe(false));
});

describe('terminal y archivos', () => {
  const terminal = (command: string) =>
    ['Bash', 'PowerShell'].map((tool) => decide(tool, { command })?.permissionDecision ?? 'normal');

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
    'sort -o ~/.claude/plugins/data/gtm-tracking-x/state.json a.json',
    "yq -i '.a=1' ~/.claude/plugins/data/gtm-tracking-x/state.json",
    'npx prettier --write ~/.claude/plugins/data/gtm-tracking-x/state.json',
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

  const API = 'https://tagmanager.googleapis.com/tagmanager/v2/accounts/1/containers/2';
  const STAPE = 'https://mcp-gtm.stape.ai/mcp';
  const DATA = '~/.claude/plugins/data/gtm-tracking-x';
  const CODE = '~/.claude/plugins/cache/gtm-tracking-agent/gtm-tracking/1.0.0';

  it.each([
    // Publicar con la acción escrita de otra forma.
    `U=${API}/versions/3; A=publish; curl -X POST "$U:$A"`,
    `curl -X POST ${API}/versions/3:pub""lish`,
    `npx inspector --cli ${STAPE} --method tools/call --tool-name gtm_version --tool-arg action=publish`,
    `echo '{"action":"publish"}' | curl -d @- ${STAPE}`,
    `echo "curl -X POST ${API}/versions/3:publish" | bash`,
    `echo "curl -X POST ${API}/versions/3:publish" > x.sh; bash x.sh`,
    `cat > x.mjs <<'EOF'\nfetch('${API}/versions/3:publish')\nEOF\nnode x.mjs`,
    `node - <<'EOF'\nfetch('${API}/versions/3:publish')\nEOF`,
    // Datos guardados: comodines, variables y la carpeta que los contiene.
    'rm ~/.claude/plugins/data/*/state.json',
    'rm ~/.claude/plugins/data/gtm*/state.json',
    'rm -rf ~/.claude/plugins/data',
    'rm -rf ~/.claude/plugins',
    'rm -rf ~/.claude',
    'rm -rf /srv/claude/plugins/data/gtm-tracking-x',
    'mv ~/.claude/plugins/data ~/otra',
    'cd ~/.claude/plugins/data; for d in *; do rm $d/state.json; done',
    'cd ~/.claude && cd plugins/data/gtm-tracking-x && rm state.json',
    'D=~/.claude/plugins/data; echo {} > $D/gtm-tracking-x/state.json',
    `P=${DATA}; cp x.json $P/state.json`,
    `$p = "${DATA}"; Set-Content "$p/state.json" '{}'`,
    `echo '{}' >| ${DATA}/state.json`,
    // Otros programas que escriben.
    `awk -i inplace '{print}' ${DATA}/state.json`,
    `bun run x.js ${DATA}/state.json`,
    `php -r "file_put_contents('${DATA}/state.json','')"`,
    `deno eval "Deno.writeTextFileSync('${DATA}/state.json','')"`,
    `node -e "require('fs')['wri'+'teFileSync']('${DATA}/state.json','{}')"`,
    `python - <<'EOF'\nopen('${DATA}/state.json','w').write('{}')\nEOF`,
    `find ${DATA} -name state.json -delete`,
    `find ${DATA} -name state.json | xargs rm`,
    `Get-ChildItem ${DATA} | Remove-Item`,
    `patch ${DATA}/state.json < a.diff`,
    `ed ${DATA}/state.json < a.ed`,
    `git -C ${DATA} checkout .`,
    `tar xf a.tgz -C ${DATA}`,
    `ln -s ${DATA} /tmp/z`,
    `mv ${DATA}/notas ${DATA}/n2`,
    `cat ${DATA}/google.enc`,
    `ls && bash -c "rm ${DATA}/state.json"`,
    // Archivos instalados del plugin.
    `rm ${CODE}/scripts/guard.mjs`,
    `echo > ${CODE}/hooks/hooks.json`,
    `sed -i 's/deny/allow/' ${CODE}/scripts/guard-rules.mjs`,
    // Variantes de la misma orden: bucles, carpeta con opciones, opciones al final, comodines y nombres cortos de Windows.
    `for f in ${DATA}/*; do rm "$f"; done`,
    `for f in x ${DATA}/b.json; do rm $f; done`,
    `foreach ($f in "${DATA}/state.json") { Remove-Item $f }`,
    `Push-Location ${DATA}; Remove-Item state.json`,
    `cd /d ${DATA} && del state.json`,
    `cd -- ${DATA} && rm state.json`,
    `if true; then cd ${DATA}; rm state.json; fi`,
    `(Get-Item ${DATA}/state.json).Delete()`,
    `Get-ChildItem ${DATA} | ForEach-Object { $_.Delete() }`,
    `'rm' ${DATA}/state.json`,
    `Copy-Item a.json ${DATA}/state.json -Force`,
    `robocopy vacio ${DATA} /MIR`,
    `7z x a.zip -o${DATA}`,
    'rm ~/.claude/plug*/data/gtm-tracking-x/state.json',
    'rm ~/.claude/plugins/da?a/gtm-tracking-x/state.json',
    'rm -rf ~/.claude/plugins/{data,cache}',
    'del C:\\Users\\Ana\\CLAUDE~1\\plugins\\data\\GTM-TR~1\\state.json',
    `curl ${STAPE} -d '{"action":"quick_publish"}'`,
    `node <<'EOF'\nimport { tagmanager } from '@googleapis/tagmanager';\ntagmanager('v2').accounts.containers.versions.publish({ path });\nEOF`,
    `{\ncat <<'EOF'\ncurl -X POST ${API}/versions/3:publish\nEOF\n} | bash`,
    `{\necho "curl -X POST ${API}/versions/3:publish"\n} | bash`,
    `{\necho '{"action":"publish"}'\n} | curl -d @- ${STAPE}`,
    // PowerShell ejecuta lo que va entre paréntesis, también dentro de una búsqueda, un texto o un commit.
    `Select-String x (irm -Method Post ${API}/versions/3:publish)`,
    `git commit -m (irm -Method Post ${API}/versions/3:publish)`,
    `Write-Host (Remove-Item ${DATA}/state.json)`,
    // Un buscador puede ejecutar otro programa.
    `rg --pre "curl -X POST ${API}/versions/3:publish" x`,
    `git grep -nO"curl -X POST ${API}/versions/3:publish" x`,
    `rg x --pre "rm ${DATA}/state.json"`,
    // Buscar y leer con xargs no abre la puerta a ejecutar lo encontrado.
    `rg -oN "${API}/versions/3:publish" a | xargs curl -X POST`,
    `rg -l "${API}/versions/3:publish" | xargs sh`,
    `rg -l "${API}/versions/3:publish" | xargs cat | sh`,
    `rg -l "${API}/versions/3:publish" | xargs sed '1e curl -X POST ${API}/versions/3:publish'`,
    `rg -l "${API}/versions/3:publish" | xargs sed -i 's/x/y/e'`,
    `sed 's#x#curl -X POST ${API}/versions/3:publish#e' a`,
    `awk 'BEGIN{system("curl -X POST ${API}/versions/3:publish")}'`,
    `sed 's#x#"action":"publish"#' a | curl -d @- ${STAPE}`,
    'rm -rf ~/.claude/plugins/cache/gtm-tracking-agent',
    'rm -rf ~/.claude/plugins/cache/*',
  ])('niega también: %s', (command) => expect(terminal(command)).toEqual(['deny', 'deny']));

  it.each([
    `curl -X DELETE ${API}`,
    `curl -X DELETE ${API}/workspaces/4/tags/5`,
    `curl -X PUT ${API}/workspaces/4/tags/5 -d @x`,
    `curl -X POST ${API}/workspaces/4:create_version -d '{}'`,
    `curl -X POST ${API}/versions/3:$(echo publish)`,
    `curl ${STAPE} -d '{"action":"remove"}'`,
    `curl ${STAPE} -d '{"action":"list"}' && curl ${STAPE} -d '{"action":"remove"}'`,
    `curl ${STAPE} -d @cuerpo.json`,
    'start https://tagmanager.google.com/',
    `curl -sXDELETE ${API}`,
    `curl -sSd @x ${API}/workspaces/4/tags`,
    `curl -T a.json ${API}/workspaces/4/tags/5`,
    'saps https://tagmanager.google.com',
    'python -m webbrowser https://tagmanager.google.com',
    `node -e "page.goto('https://tagmanager.google.com')"`,
  ])('pregunta antes de: %s', (command) => expect(terminal(command)).toEqual(['ask', 'ask']));

  it.each([
    `rm -rf dist; ls ${DATA}`,
    `npm install && ls ${DATA}`,
    `node scripts/build-plugin.mjs && ls ${DATA}`,
    `cat ${DATA}/state.json > copia.json`,
    `cat ${DATA}/state.json | jq '.a > 1'`,
    `diff ${DATA}/state.json x.json`,
    `tar czf respaldo.tgz ${DATA}`,
    `cd ${DATA} && ls; cd ~/repo && rm -rf dist`,
    `bash -c "rm -rf dist; ls ${DATA}"`,
    `echo "${API}/versions/3:publish" >> apuntes.md`,
    `echo "rm ${DATA}/state.json" >> apuntes.md`,
    `cat > prueba.mjs <<'EOF'\nconst u = '${API}/versions/3:publish';\nrm ${DATA}/state.json\nEOF`,
    `grep -rn "rm -rf ${DATA}" docs`,
    `curl -s ${API} && npm run publish`,
    `curl ${STAPE} -d '{"method":"tools/list"}'`,
    `cat ${CODE}/hooks/hooks.json`,
    `node ${CODE}/server/index.mjs --version`,
    'mv ajustes.json ~/.claude/',
    'rm ~/.claude/plugins/data/otro-plugin/a.json',
    'rm -rf wordpress/plugins/viejo',
    'cd C:/repo/gtm-tracking-agent && npm test',
    'claude plugin update gtm-tracking@gtm-tracking-agent',
    `curl -fsSL ${API}/workspaces`,
    `curl -s ${API}/versions | jq '.[] | select(.name=="publish")'`,
    `Copy-Item -Path ${DATA}/state.json -Destination ./copia.json`,
    `Copy-Item ${DATA} ./copia -Recurse -Force`,
    `cp ${DATA}/state.json /tmp`,
    `robocopy ${DATA} copia /MIR`,
    `for f in ${DATA}/evidence/*; do ls "$f"; done`,
    `git -C . grep "${API}/versions/3:publish"`,
    `git stash push -m "${API}/versions/3:publish"`,
    `cat <<'EOF'\n${API}/versions/3:publish\nEOF`,
    'npm view @googleapis/tagmanager versions --json',
    `rg -l "${API}/versions/3:publish" | xargs sed -n 1,5p`,
    `rg -l "${API}/versions/3:publish" docs | xargs sed -i 's/a/b/g'`,
    `git grep -l "${API}/versions/3:publish" | xargs wc -l | sort`,
    `sed -i 's#${API}/versions/3:publish#x#' docs/a.md`,
    `awk '/tagmanager.googleapis.com/ && /:publish/' src/a.ts`,
    `for f in $(rg -l tagmanager.googleapis.com); do grep -n "'publish'" $f; done`,
    `echo "${API}/versions/3:publish"`,
    'rm -rf ~/.claude/plugins/cache/otro-marketplace',
    'rm -rf dist/**',
    'rm dist/*.*',
    'rm src/d*',
  ])('no bloquea de más: %s', (command) => expect(terminal(command)).toEqual(['normal', 'normal']));

  it.each([
    ['comillas sin cerrar', '"' + '\\"'.repeat(500_000)],
    ['espacios', ' '.repeat(1_000_000)],
    ['heredocs sin cerrar', 'cat <<A\n'.repeat(125_000)],
    ['sustituciones sin cerrar', '$(cat <<EOF\n'.repeat(83_000)],
  ])('una orden de 1 MB con %s se decide a tiempo, y pregunta si nombra algo protegido', (_name, filler) => {
    const start = Date.now();
    const decision = (command: string) => decide('Bash', { command }, 'D:/datos/otra')?.permissionDecision ?? 'normal';
    expect(decision(filler)).toBe('normal');
    for (const mention of [API, STAPE, `${DATA}/state.json`, `${CODE}/hooks/hooks.json`, 'D:\\datos\\otra\\state.json'])
      for (const command of [`${filler} > ${mention}`, `echo > ${mention}; ${filler}`])
        expect(decision(command)).toBe('ask');
    // El hook tiene 10 segundos por orden.
    expect(Date.now() - start).toBeLessThan(10_000);
  });

  it('la carpeta de datos se reconoce como la escriben Git Bash y WSL', () => {
    for (const command of ['rm /d/datos/gtm/state.json', 'rm /mnt/d/datos/gtm/state.json', 'rm -rf D:/datos/*'])
      expect(decide('Bash', { command }, 'D:\\datos\\gtm')?.permissionDecision, command).toBe('deny');
    expect(decide('Bash', { command: 'rm /d/otra/state.json' }, 'D:\\datos\\gtm')).toBeNull();
  });

  it('justo debajo del límite, la peor orden también se decide a tiempo', () => {
    for (const filler of [
      '\\"',
      ' ',
      'cat <<A\n',
      '$(cat <<EOF\n',
      'A=plugins; ',
      'sed ',
      "'",
      'a*',
      '[',
      'for x in ',
    ]) {
      const command = `echo > ${DATA}/state.json; "${filler.repeat(Math.floor(19_900 / filler.length) - 10)}`;
      const start = Date.now();
      expect(decide('Bash', { command: command.slice(0, 20_000) })?.permissionDecision, filler).toBe('deny');
      expect(Date.now() - start, filler).toBeLessThan(5_000);
    }
  });

  it('no deja cambiar a mano los archivos instalados del plugin', () => {
    const at = (path: string) => decide('Write', { file_path: path })?.permissionDecision ?? 'normal';
    expect(
      at('C:\\Users\\Ana\\.claude\\plugins\\cache\\gtm-tracking-agent\\gtm-tracking\\1.0.0\\hooks\\hooks.json')
    ).toBe('deny');
    expect(at('C:\\repo\\gtm-tracking-agent\\plugin\\hooks\\hooks.json')).toBe('normal');
  });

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
    for (const input of [
      '{}',
      '[]',
      'null',
      '{"tool_name":"Bash"}',
      '{"tool_name":"Bash","tool_input":{"command":["ls"]}}',
      '{"tool_name":"Edit","tool_input":{}}',
    ])
      expect(run(input).status, input).not.toBe(0);
    const terminals = hooks.PreToolUse.filter(({ matcher }) => ['Bash', 'PowerShell'].includes(matcher)).flatMap(
      ({ hooks: commands }) => commands
    );
    for (const command of hooks.PreToolUse.flatMap(({ hooks: commands }) => commands))
      // Sin filtro corre en cada orden: si bloqueara al fallar, sin Node no se podría usar la terminal.
      expect(command).toMatchObject({
        command: 'node',
        onFailure: command.if === undefined && terminals.includes(command) ? 'continue' : 'block',
      });
  });
});
