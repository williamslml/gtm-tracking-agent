/**
 * Hook PreToolUse. Evita que algo se publique o se borre en GTM por fuera del
 * plugin, pide confirmar el borrado de versiones de prueba, y que se cambien a mano las pruebas y los permisos guardados.
 * Lo que no reconoce sigue su curso normal. Si falla, `onFailure: "block"`
 * detiene la llamada.
 */
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { pathToFileURL } from 'node:url';

const PUBLISH = /publish|roll_?back|set_?latest|make_?live|go_?live/;
/** En la terminal solo cuenta la llamada, no una palabra parecida como `published`. */
const PUBLISH_CALL = /(:|%3A)\s*(publish|set_?latest)\b|\.\s*(publish|set_?latest)\s*\(|["'](publish|set_?latest)["']/i;
const DELETE = /(^|_)(delete|remove|cleanup|purge|trash)/;
/** Cambian o quitan muchas piezas de una vez. */
const BULK = /^(bulk_?update|combine|move_?tag_?id)$/;
const READ_VERB = '(get|list|read|find|search|scan|describe|export|show)';
const READ_TOOL = new RegExp(`^(gtm_|gtag_|tagmanager_)?${READ_VERB}(_|$)|_(read|get|list|status|guide)$`);
const READ_ACTION = new RegExp(`^(${READ_VERB}(_|$)|live$|latest$|status$)`);
/** Un environment decide qué versión sirve un sitio y su código da acceso a borradores. */
const RESTRICTED = /environment|permission/;
const RISKY_HTML = /\beval\s*\(|new\s+Function\s*\(|document\s*\.\s*write|<script[^>]+src\s*=\s*["']?http:/i;
const ACTION_KEYS = new Set([
  'action',
  'actions',
  'operation',
  'method',
  'op',
  'command',
  'verb',
  'tool',
  'tool_name',
  'toolname',
]);
/** Una dirección solo cuenta si es de la API: un tag también guarda direcciones del sitio. */
const ADDRESS_KEYS = new Set(['path', 'url', 'endpoint', 'uri']);
const API_ADDRESS = /accounts\/|tagmanager/i;
const GTM_API =
  /tagmanager\.googleapis\.com|googleapis\.com\/tagmanager|(build|discovery)\(\s*['"]tagmanager|serviceName\s*=\s*['"]tagmanager|google\.tagmanager\(|\bstape\.(io|ai)\b/i;
const GTM_WEB = /^(https?:\/\/)?tagmanager\.google\.com/i;

const deny = (reason) => ({ permissionDecision: 'deny', permissionDecisionReason: reason });
const ask = (reason) => ({ permissionDecision: 'ask', permissionDecisionReason: reason });

const ONLY_A_PERSON =
  'Publicar o volver a una versión anterior en Google Tag Manager se hace solo con /gtm-tracking:publish o /gtm-tracking:rollback, que le piden la confirmación a la persona en un diálogo. No uses otro medio.';
/** Ya abren su propio diálogo: preguntar otra vez no agrega nada. */
const OWN_WITH_DIALOG = new Set(
  ['gtm_publish_version', 'gtm_delete_elements'].map((tool) => `mcp__plugin_gtm-tracking_gtm__${tool}`)
);

const snake = (text) =>
  text
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[\s-]+/g, '_')
    .toLowerCase();

/** Todos los textos de la llamada con su clave, también dentro de un lote. */
function textsIn(value, key = '') {
  if (typeof value === 'string') return [[key, value]];
  if (Array.isArray(value)) return value.flatMap((item) => textsIn(item, key));
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([name, item]) => textsIn(item, name));
  return [];
}

/** `type` también es el tipo de un tag: solo cuenta si es exactamente una orden de publicar. */
const PUBLISH_TYPE = /^((quick_)?publish(_version)?|set_latest|roll_?back)$/;

/** Una lectura puede hablar de lo publicado: `getPublished`. */
const isPublish = (action) => PUBLISH.test(READ_ACTION.test(action) ? action.replace(/published/g, '') : action);
/** `name` suele ser el nombre de un tag: solo cuenta si nombra una herramienta de GTM. */
const PUBLISH_TOOL = /^(gtm|gtag|tagmanager)_(?!get|list|read)\w*(publish|set_latest)/;

function decideGtmServer(tool, input) {
  const texts = textsIn(input);
  const actions = texts
    .filter(
      ([key, value]) =>
        ACTION_KEYS.has(key.toLowerCase()) || (ADDRESS_KEYS.has(key.toLowerCase()) && API_ADDRESS.test(value))
    )
    .map(([, value]) => snake(value));
  const onlyReads = READ_TOOL.test(tool) || (actions.length > 0 && actions.every((action) => READ_ACTION.test(action)));
  if (
    (!onlyReads && PUBLISH.test(tool)) ||
    actions.some(isPublish) ||
    texts.some(
      ([key, value]) =>
        (key.toLowerCase() === 'type' && PUBLISH_TYPE.test(snake(value))) ||
        (key.toLowerCase() === 'name' && PUBLISH_TOOL.test(snake(value)))
    )
  )
    return deny(ONLY_A_PERSON);
  if (onlyReads) return null;
  if (RESTRICTED.test(tool)) {
    return deny(
      'Los environments y los permisos de Google Tag Manager los cambia una persona en tagmanager.google.com: un environment decide qué versión recibe un sitio.'
    );
  }
  const deletes =
    DELETE.test(tool) ||
    actions.some((action) => DELETE.test(action) || BULK.test(action)) ||
    texts.some(([key, value]) => key === 'changeStatus' && value === 'deleted');
  if (deletes)
    return ask('Esto borra o cambia varias cosas a la vez en Google Tag Manager. Confirma que es lo que quieres.');
  if (texts.some(([, value]) => RISKY_HTML.test(value))) {
    return ask(
      'Este código personalizado usa algo peligroso, como eval, document.write o un script sin https, y por aquí no pasa por la revisión del plugin. Confirma que lo quieres así.'
    );
  }
  return null;
}

const PROTECTED_DATA =
  'Aquí se guardan las pruebas, los permisos y el acceso a Google del plugin: solo los cambian sus herramientas. Vuelve a correr el QA o pide la confirmación que falta.';

/** Buscar o registrar un texto no llama a ninguna API. Con una sustitución adentro, sí podría. */
const ONLY_TEXT =
  /^\s*(git\s+(commit|log|diff|show|grep|tag)|e?grep|rg|findstr|select-string|sls)\b(?!.*(\$\(|`|<\())/i;
const API_WRITE =
  /(\b|-X)(PUT|PATCH|POST|DELETE)\b|\.(update|create|delete|patch|insert|reauthorize)\(|\s(-d|-F|--data[\w-]*|--json|--form[\w-]*|-body)\b/i;
const FILE_WRITE =
  /(^|[\s;&|(/\\"'])((rm|rmdir|rd|mv|move|cp|copy|xcopy|robocopy|scp|rsync|tee|sponge|dd|wget|del|erase|touch|truncate|ln|install|mklink|unzip|tar|ri|mi|ci|cpi|sc|ac|ni|clc|(remove|move|copy|rename|clear|new|set)-(item|content)|(add-content|out-file|expand-archive))(\.exe)?(\s|$)|(sed|perl|ruby)\s([^;&|\n]*\s)?(-\w*i|--in-place))|\bcurl\s[^;&|\n]*(\s-\w*o|--output|-O)|\[(system\.)?io\.\w+\]::(write|append|delete|move|copy|create|replace|open)/i;
const INTERPRETER = /(^|[\s;&|(/\\])(python3?|py|node|perl|ruby)(\.exe)?\s/i;
/** Código a la vista, que se puede leer para saber si escribe. De un archivo aparte no se sabe. */
const INLINE_CODE = /\s-(c|e|p|pe)\b|json\.tool|<</;
const CODE_WRITES =
  /write|append|unlink|remove|rename|rmtree|\brm(Sync)?\(|copy|truncate|replace\(|\.dump\(|open\([^)]*,\s*(mode\s*=\s*)?['"][wax+r]*[wax+]|subprocess|child_process|os\.system|base64|fromCharCode/i;

const writesFiles = (command) =>
  FILE_WRITE.test(command) || (INTERPRETER.test(command) && (!INLINE_CODE.test(command) || CODE_WRITES.test(command)));

/** El mensaje de un commit puede ocupar varias líneas y nombrar cualquier cosa. Una sustitución sí se ejecuta. */
const withoutMessages = (command) =>
  command
    .replace(/\$\(cat <<-?\s*(['"])(\w+)\1\r?\n[\s\S]*?\n\s*\2\s*\)/g, 'texto')
    .replace(/^([^\n]*\b(?:git|gh)\s[^\n]*)<<-?\s*(['"])(\w+)\2([^\n]*)\r?\n[\s\S]*?\n\s*\3\s*$/gm, '$1$4')
    .replace(
      /\b(git\s+(commit|tag)|gh\s+(pr|issue|release))\b(?:[^"'&|;\n$`<]|"(?:[^"`$\\]|\\.|\$(?!\())*"|'[^']*')*/gi,
      ' '
    );

/** Ruta dentro de los datos del plugin (`''` es la carpeta), o null si queda fuera. */
function insidePluginData(path, dataDir) {
  const normal = (text) => posix.normalize(text.replace(/\\/g, '/')).replace(/\/$/, '').toLowerCase();
  const file = normal(path);
  const root = dataDir ? normal(dataDir) : null;
  if (root !== null && (file === root || file.startsWith(`${root}/`))) return file.slice(root.length + 1);
  const found = /(?:^|\/)plugins\/data\/gtm-tracking[^/]*(?:\/(.*))?$/.exec(file);
  return found ? (found[1] ?? '') : null;
}

// Las notas son de la persona: Claude puede editarlas.
const isProtected = (inside) => inside !== null && inside !== 'notas' && !inside.startsWith('notas/');

const QUOTED = /"(?:[^"\\]|\\.)*"|'[^']*'/g;
/** Un `|` o un `;` entre comillas no separa órdenes. */
function splitCommands(command) {
  const quoted = [];
  const bare = command.replace(QUOTED, (text) => `\u0001${quoted.push(text) - 1}\u0002`);
  return bare
    .split(/&&|\|\||(?<![>&])&(?![>&\d])|[;|\n]/)
    .map((part) => part.replace(/\u0001(\d+)\u0002/g, (_all, index) => quoted[Number(index)]));
}

const RUNS_TEXT =
  /\b(ba|z)?sh(\.exe)?\s+-\w*c\b|\beval\b|\bcmd(\.exe)?\s+\/c|\b(powershell|pwsh)\b|\biex\b|invoke-expression/i;
/** `2>/dev/null` no escribe en los datos, y un `>` entre comillas es una comparación. */
function redirects(command) {
  const text = RUNS_TEXT.test(command) ? command : command.replace(QUOTED, 'texto');
  return text.replace(/\d?>+\s*(&\d|\/dev\/null|\$null|nul\b)/gi, ' ').includes('>');
}

/** Copiar hacia afuera no cambia los datos. */
function isCopyOut(part) {
  if (
    !/^\s*(cp|copy|copy-item|cpi)\s/i.test(part) ||
    /\s(-t|--target\S*|-dest\w*)\b/i.test(part) ||
    part.includes('$(')
  )
    return false;
  const target = part
    .match(/"[^"]*"|'[^']*'|\S+/g)
    .at(-1)
    .replace(/^["']|["']$/g, '');
  return !isProtected(insidePluginData(target));
}

const READS_ONLY = /["']?action["']?\s*:\s*["'](get|list|read|find|search|live|latest)\w*["']/i;

function decideTerminal(command) {
  const calls = splitCommands(withoutMessages(command))
    .filter((part) => !ONLY_TEXT.test(part))
    .join('\n')
    // Windows escapa las comillas del JSON.
    .replace(/[\\`]+(?=["'])/g, '');
  const changesAccess =
    /environments?\b|user_?permissions?\b/i.test(calls) && API_WRITE.test(calls) && !READS_ONLY.test(calls);
  if (GTM_API.test(calls) && (PUBLISH_CALL.test(calls) || changesAccess)) return deny(ONLY_A_PERSON);

  const paths = [...command.matchAll(/[^\s"'=;|&<>()]*plugins[\\/]+data[\\/]+gtm-tracking[^\s"';|&<>()]*/gi)].map(
    ([path]) => insidePluginData(path)
  );
  const enters = /\b(cd|pushd|sl|set-location)\s+["']?[^\s"';&|]*plugins([\\/]+data)?[\\/]?["']?(?=\s|[;&|]|$)/i.exec(
    command
  );
  if (enters) {
    const inside = enters[2] ? /gtm-tracking[^\s"';|&<>()]*/gi : /data[\\/]+gtm-tracking[^\s"';|&<>()]*/gi;
    for (const [path] of command.slice(enters.index + enters[0].length).matchAll(inside))
      paths.push(insidePluginData(`plugins/${enters[2] ? 'data/' : ''}${path}`));
  }
  if (!paths.some(isProtected)) return null;
  if (/google\.enc|credentials/i.test(command)) return deny(PROTECTED_DATA);
  const rest = enters
    ? command
    : splitCommands(command)
        .filter((part) => !isCopyOut(part))
        .join('\n');
  return redirects(rest) || writesFiles(rest) ? deny(PROTECTED_DATA) : null;
}

function decideFile(filePath, dataDir) {
  return isProtected(insidePluginData(filePath, dataDir)) ? deny(PROTECTED_DATA) : null;
}

export function decide(toolName, input, dataDir = process.env.CLAUDE_PLUGIN_DATA) {
  if (toolName === 'Bash' || toolName === 'PowerShell') return decideTerminal(String(input?.command ?? ''));
  if (toolName === 'Write' || toolName === 'Edit' || toolName === 'NotebookEdit')
    return decideFile(String(input?.file_path ?? input?.notebook_path ?? ''), dataDir);
  if (OWN_WITH_DIALOG.has(toolName)) return null;
  const [, server = '', ...rest] = toolName.split('__');
  const tool = snake(rest.join('__'));
  if (/gtm|tag[ _-]?manager|stape/i.test(server) || /gtm|tag_?manager/.test(tool)) return decideGtmServer(tool, input);
  if (textsIn(input).some(([key, value]) => key === 'url' && GTM_WEB.test(value.trim()))) {
    return ask(
      'Claude va a abrir la web de Google Tag Manager con tu cuenta. Ahí no debe publicar ni revertir: permítelo solo si le pediste mirar algo.'
    );
  }
  return null;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { tool_name: toolName, tool_input: input } = JSON.parse(readFileSync(0, 'utf8'));
  if (typeof toolName !== 'string') throw new Error('Falta el nombre de la herramienta.');
  const decision = decide(toolName, input);
  if (decision)
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...decision } }));
}
