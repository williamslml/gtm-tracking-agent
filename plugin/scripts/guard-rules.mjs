/**
 * Reglas del hook PreToolUse, que ejecuta guard.mjs. Evitan que algo se publique, se cambie o se borre en GTM por
 * fuera del plugin, y que se cambien a mano las pruebas, los permisos guardados y los archivos instalados.
 *
 * Publicar por otro medio se niega. Una escritura o una duda se pregunta. Una lectura sigue su curso normal.
 * Son filtros de texto: evitan errores, no aíslan (docs/SECURITY.md).
 */
import { posix } from 'node:path';

const deny = (reason) => ({ permissionDecision: 'deny', permissionDecisionReason: reason });
const ask = (reason) => ({ permissionDecision: 'ask', permissionDecisionReason: reason });

const ONLY_A_PERSON = deny(
  'Publicar o volver a una versión anterior en Google Tag Manager se hace solo con /gtm-tracking:publish o /gtm-tracking:rollback, que le piden la confirmación a la persona en un diálogo. No uses otro medio.'
);
const OUTSIDE_CHANGE = ask(
  'Esto cambia Google Tag Manager por fuera del plugin, sin sus pruebas ni su registro. Confirma que es lo que quieres.'
);
const OPENS_GTM = ask(
  'Claude va a abrir la web de Google Tag Manager con tu cuenta. Ahí no debe publicar ni revertir: permítelo solo si le pediste mirar algo.'
);
const PROTECTED_DATA = deny(
  'Aquí se guardan las pruebas, los permisos y el acceso a Google del plugin: solo los cambian sus herramientas. Vuelve a correr el QA o pide la confirmación que falta.'
);
const PROTECTED_CODE = deny(
  'Estos son los archivos instalados del plugin y sus controles. Se cambian actualizando o reinstalando el plugin, no a mano.'
);

// ---------------------------------------------------------------------------
// Rutas protegidas

const NAMES = ['.claude', 'plugins', 'data', 'cache'];
/** Con un comodín (plug*, da?a), una llave de {data,cache} o el nombre corto de Windows (CLAUDE~1). */
function readSegment(segment) {
  if (segment.length > 40 || !/[*?{}[]|~\d/.test(segment)) return segment;
  if (/^claude~\d$/.test(segment)) return '.claude';
  const bare = segment.replace(/^\{|\}$/g, '');
  // `*`, `**` o `*.*` son cualquier cosa, no estas carpetas.
  if (!/[a-z].*[a-z]/.test(bare)) return segment;
  const glob = bare
    .replace(/[.+^$()|\\{}]/g, '\\$&')
    .replace(/\[[^\]]*\]|\?|\[/g, '.')
    .replace(/\*+/g, '.*');
  const shape = new RegExp(`^${glob}$`);
  return NAMES.find((name) => shape.test(name)) ?? segment;
}

const normal = (path) => {
  const slashes = path.replace(/\\/g, '/').replace(/^\/\/\?\//, '');
  // Git Bash y WSL escriben la unidad como carpeta: /c/Users, /mnt/c/Users.
  const drive = posix.normalize(slashes).replace(/^\/(?:mnt\/|cygdrive\/)?([a-z])(?=\/|$)/i, '$1:');
  return drive.replace(/\/$/, '').toLowerCase().split('/').map(readSegment).join('/');
};

const PLUGIN = 'gtm-tracking';
/** `*`, `gtm*`, `GTM-TR~1` o `$d` pueden ser la carpeta del plugin. */
const canBePlugin = (segment) => {
  const known = segment.split(/[*?[{$%~]/)[0];
  return segment.startsWith(PLUGIN) || (known !== segment && PLUGIN.startsWith(known));
};

/** Una carpeta `.claude` sin más, y dónde está la del usuario. */
const BARE_CLAUDE = /(?:^|\/)\.claude(?:\/\*)?$/;
const IN_HOME =
  /^(?:~[^/]*|\$\{?(?:env:)?(?:home|userprofile)\}?|%(?:userprofile|homepath)%|(?:[a-z]:)?\/(?:users|home)\/[^/]+|\/root)\/\.claude(?:\/\*)?$/;

/**
 * Qué toca una ruta: `data` y `code` están protegidas; `parent` las contiene, así que solo importa si se borra o se
 * mueve. `folder` es un `.claude` fuera de la carpeta del usuario, como el de un proyecto, o que no se sabe dónde
 * está. Las notas son de la persona y Claude puede editarlas.
 */
function locate(path, dataDir) {
  const file = normal(path);
  const root = dataDir ? normal(dataDir) : null;
  const inData = (inside) => (inside === 'notas' || inside.startsWith('notas/') ? null : 'data');
  if (root !== null && (file === root || file.startsWith(`${root}/`))) return inData(file.slice(root.length + 1));
  const folder = file.replace(/\/\*$/, '');
  if (root !== null && root.startsWith(`${folder}/`) && folder.length > 2) return 'parent';
  const found = /(?:^|\/)plugins\/(data|cache\/[^/]+)\/([^/]+)(?:\/(.*))?$/.exec(file);
  if (found && canBePlugin(found[2])) return found[1] === 'data' ? inData(found[3] ?? '') : 'code';
  const holds = /(?:^|\/)\.claude(?:\/\*|\/plugins(?:\/(?:\*|data|cache(?:\/([^/]+))?))?)?$/.exec(file);
  // El marketplace se llama gtm-tracking-agent; la copia de otro no contiene este plugin.
  if (!holds || (holds[1] !== undefined && !canBePlugin(holds[1]))) return null;
  // Con una variable sin resolver no se sabe dónde está.
  return BARE_CLAUDE.test(file) && !IN_HOME.test(file) && !/[$%]/.test(file) ? 'folder' : 'parent';
}

const CLAUDE_FOLDER = ask(
  'Esto borra o mueve una carpeta .claude. Si es la de tu usuario, se pierden las pruebas, los permisos y el acceso a Google del plugin. Confirma que es lo que quieres.'
);

const protectedAnswer = (kind) => (kind === 'code' ? PROTECTED_CODE : PROTECTED_DATA);

function decideFile(path, dataDir) {
  const kind = locate(path, dataDir);
  return kind === 'data' || kind === 'code' ? protectedAnswer(kind) : null;
}

// ---------------------------------------------------------------------------
// La API de GTM, en una orden o en una dirección

const GTM_API =
  /tagmanager\.googleapis\.com|googleapis\.com\/tagmanager|['"]@googleapis\/tagmanager|(build|discovery)\(\s*['"]tagmanager|serviceName\s*=\s*['"]tagmanager|google\.tagmanager\(|\bstape\.(io|ai)\b/i;
/** Solo cuenta la llamada, no una palabra parecida como `published`. */
const PUBLISH_CALL =
  /(:|%3A)\s*(publish|set_?latest)\b|\.\s*(publish|set_?latest)\s*\(|["']((quick_?)?publish|set_?latest)["']|=\s*((quick_?)?publish|set_?latest)\b/i;
const API_WRITE =
  /(\b|-[a-z]*X)(PUT|PATCH|POST|DELETE)\b|\.(update|create\w*|delete|patch|insert|reauthorize)\(|\s(--data[\w-]*|--json|--form[\w-]*|--upload-file|--post-\w+|--body-\w+|-body|--tool-arg)\b/i;
/** Con mayúsculas exactas y también juntas: `-sSd` envía datos y `-f` no. */
const CURL_SENDS = /\bcurl(\.exe)?\s([^;&|\n]*\s)?-[a-zA-Z]*[dFT](?=[\s@'"{]|$)/;
const ACCESS = /environments?\b|user_?permissions?\b/i;

/** Un pedido MCP dice su acción en el texto: es lectura solo si todas lo son. */
function readsOnly(text) {
  const actions = [...text.matchAll(/["']?\baction["']?\s*[:=]\s*["']?(\w+)/gi)].map(([, action]) => action);
  if (actions.length > 0) return actions.every((action) => /^(get|list|read|find|search|live|latest)/i.test(action));
  const methods = [...text.matchAll(/["']method["']\s*:\s*["']([\w/]+)/gi)].map(([, method]) => method);
  return methods.length > 0 && methods.every((method) => /^(tools\/list|initialize|ping|get)$/i.test(method));
}

function decideApi(text) {
  if (!GTM_API.test(text)) return null;
  if (PUBLISH_CALL.test(text)) return ONLY_A_PERSON;
  if (!(API_WRITE.test(text) || CURL_SENDS.test(text)) || readsOnly(text)) return null;
  return ACCESS.test(text) ? ONLY_A_PERSON : OUTSIDE_CHANGE;
}

// ---------------------------------------------------------------------------
// La web de GTM

const GTM_HOST = 'tagmanager.google.com';
const OPENS_IN_CODE = /(goto|open|location|href|navigate|assign|replace)[\s\S]{0,80}tagmanager\.google\.com/i;

/** También como destino de otra dirección de Google: `accounts.google.com/…?continue=…` o `google.com/url?q=…`. */
function opensGtmWeb(address) {
  const text = address.trim().replace(/^view-source:/i, '');
  const url = /^[a-z][\w+.-]*:/i.test(text) ? text : `https://${text.replace(/^\/+/, '')}`;
  if (!URL.canParse(url)) return false;
  const { hostname: written, pathname, searchParams } = new URL(url);
  const hostname = written.replace(/\.$/, '');
  const forwards =
    hostname === 'accounts.google.com' || (/^(www\.)?google\.com$/.test(hostname) && pathname === '/url');
  if (hostname === GTM_HOST || hostname.endsWith(`.${GTM_HOST}`)) return true;
  return forwards && [...searchParams.values()].some((value) => value.includes(GTM_HOST));
}

// ---------------------------------------------------------------------------
// Terminal: partir la orden

const QUOTED = /"(?:[^"\\]|\\.)*"|'[^']*'/g;
const SUBSTITUTION = /\$\(|`|<\(/;
/** Fuera de comillas, PowerShell ejecuta lo que va entre paréntesis: `Write-Host (Remove-Item x)`. */
const callsInside = (part) => SUBSTITUTION.test(part) || /(^|[\s=,@&])\(/.test(part.replace(QUOTED, '""').trimStart());
/** Ejecuta lo que le llega como texto. */
const SHELL =
  /(^|[\s;&|({/\\])((ba|z|da)?sh|eval|cmd(\.exe)?\s+\/c|powershell|pwsh|iex|invoke-expression|source)(\.exe)?(\s|$)/i;
const INTERPRETER = /(^|[\s;&|(/\\])(python3?|py|node|bun|deno|perl|ruby|php|osascript)(\.exe)?(\s|$)/i;
/** Actúa sobre lo que recibe por la tubería. */
const ACTS_ON_INPUT =
  /\b(xargs|parallel|while|foreach(-object)?|(remove|move|rename|clear)-item)\b|%\s*\{|(^|\s)ri(\s|$)/i;

const stripQuotes = (text) => text.replace(/^["']|["']$/g, '');

/** El mensaje de un commit puede ocupar varias líneas y nombrar cualquier cosa. Una sustitución sí se ejecuta. */
const withoutMessages = (command) =>
  command
    .replace(/\$\(cat <<-?\s*(['"])(\w+)\1\r?\n[\s\S]*?\n\s*\2\s*\)/g, 'texto')
    .replace(/^([^\n]*\b(?:git|gh)\s[^\n]*)<<-?\s*(['"])(\w+)\2([^\n]*)\r?\n[\s\S]*?\n\s*\3\s*$/gm, '$1$4')
    .replace(
      /\b(git\s+(?:-[cC]\s+\S+\s+)*(commit|tag|stash|merge)|gh\s+(pr|issue|release))\b(?:[^"'&|;\n$`<(]|"(?:[^"`$\\]|\\.|\$(?!\())*"|'[^']*')*/gi,
      ' '
    );

/** El archivo que se escribe no se usa en el resto de la orden: lo escrito no se ejecuta aquí. */
const isUnused = (target, rest) => {
  const name = stripQuotes(target).split(/[\\/]/).at(-1);
  return name !== '' && !rest.includes(name) && !SHELL.test(rest);
};

const HEREDOC = /<<-?[ \t]*(['"]?)(\w+)\1([^\n]*)\r?\n([\s\S]*?)\n[ \t]*\2(?=[ \t]*(?:\n|\)|$))/;
/** Saca los heredocs: el que solo escribe un archivo es texto; los demás son código que alguien ejecuta. */
function takeHeredocs(command) {
  const bodies = [];
  let text = command;
  for (let found = HEREDOC.exec(text); found; found = HEREDOC.exec(text)) {
    const [all, quote, , tail, body] = found;
    const before = text.slice(0, found.index);
    const line = before.slice(before.lastIndexOf('\n') + 1) + tail;
    const after = text.slice(found.index + all.length);
    const target = />{1,2}\s*("[^"]*"|'[^']*'|[^\s;|&<>]+)/.exec(line)?.[1] ?? /\btee\s+(\S+)/.exec(line)?.[1];
    const others = before.slice(0, before.lastIndexOf('\n') + 1) + after;
    // Un cat sin tubería ni destino solo lo muestra.
    const isShown =
      /^\s*cat\s*$/.test(line) &&
      !/[|(>{]/.test(others) &&
      !SHELL.test(others) &&
      (quote !== '' || !SUBSTITUTION.test(body));
    const isWritten =
      /(^|[\s;&(])(cat|tee)\b/.test(line) &&
      !line.replace(/\|\s*tee\b/, '').includes('|') &&
      target !== undefined &&
      isUnused(target, others + line.replace(target, '')) &&
      (quote !== '' || !SUBSTITUTION.test(body));
    const isText = isShown || isWritten;
    if (!isText) bodies.push(body);
    text = `${before}${isText ? '' : ` << "\u0003${bodies.length - 1}\u0003"`}${tail}${after}`;
  }
  return { text, bodies };
}

/** Aparta lo que va entre comillas, para partir una orden sin que un `|` o un `;` de un texto cuente. */
function quotesAside(command) {
  const quoted = [];
  const bare = command.replace(QUOTED, (text) => `\u0001${quoted.push(text) - 1}\u0002`);
  const restore = (part, change = (text) => text) =>
    part.replace(/\u0001(\d+)\u0002/g, (_all, index) => change(quoted[Number(index)]));
  return { bare, restore };
}

const PIPE = /(?<!>)\|/;

/** Pasos de la orden, cada uno con los tramos de su tubería. */
function stepsOf(command) {
  const { bare, restore } = quotesAside(command);
  return bare.split(/&&|\|\||(?<![>&])&(?![>&\d])|[;\n]/).map((step) => {
    const segments = step.split(PIPE).map((part) => restore(part));
    const joined = segments
      .slice(1)
      .some(
        (part) => SHELL.test(part) || ACTS_ON_INPUT.test(part) || /^\s*(python3?|node|bun|perl|ruby|php)\b/.test(part)
      );
    return joined ? [segments.join(' | ')] : segments;
  });
}

const ASSIGNS = /(?:^|[\s;&|(])(?:export\s+|\$)?([A-Za-z_]\w*)\s*=\s*("[^"]*"|'[^']*'|[^\s;&|()]+)/g;
const LOOPS = /\bfor(?:each)?\s*\(?\s*\$?([A-Za-z_]\w*)\s+in\s+([^;\n){]+)/gi;
const NAMES_PLUGIN = /plugins|\.claude|gtm-tracking/i;

/** `D=~/.claude/plugins/data; rm $D/x` se lee como `rm ~/.claude/plugins/data/x`, y la variable de un bucle, igual. */
function expandVariables(command) {
  let text = command;
  const loops = [...command.matchAll(LOOPS)].map(([, name, list]) => [
    name,
    (list.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).find((item) => NAMES_PLUGIN.test(item)) ?? '',
  ]);
  for (const [name, value] of [...[...command.matchAll(ASSIGNS)].map(([, name, value]) => [name, value]), ...loops]) {
    const plain = stripQuotes(value);
    if (NAMES_PLUGIN.test(plain)) text = text.replace(new RegExp(`\\$(?:\\{${name}\\}|${name}\\b)`, 'gi'), () => plain);
  }
  return text;
}

/** Buscar, registrar o mostrar un texto no llama a ninguna API ni cambia nada. Con una sustitución adentro, sí podría. */
const ONLY_TEXT =
  /^\s*(?:(?:do|then|else)\s+)?(git\s+(?:-[cC]\s+\S+\s+)*(commit|log|diff|show|grep|tag)|e?grep|rg|jq|findstr|select-string|sls)\b/i;
/** Opciones de un buscador que ejecutan otro programa. */
const RUNS_PROGRAM =
  /\s--(pre(?!-)|hostname-bin|open-files-in-pager|ext-diff|compress-program)\b|\bgit\s.*\bgrep\s(.*\s)?-[a-zA-Z]*O/;
const PRINTS = /^\s*(echo|printf|write-output|write-host)\b/i;
const isOnlyText = (part) =>
  ONLY_TEXT.test(part) && !callsInside(part) && !RUNS_PROGRAM.test(part) && !part.replace(QUOTED, '').includes(' | ');
const isPrinted = (part) => PRINTS.test(part) && !callsInside(part) && !part.replace(QUOTED, '').includes(' | ');

const READS_FILES = /^\s*(cat|head|tail|wc|ls|stat|file|sort|uniq|cut|e?grep|rg|basename|dirname)\b/;
/** `sed` y `awk` pueden ejecutar órdenes: solo se reconocen sus formas de mostrar o reemplazar texto. */
const SHOWS_TEXT = [
  /^\s*sed(?:\s+-(?:[nErsz]+|i[\w.]*))*(?:\s+-e)?\s+(['"]?)(?:(?:\d+|\$)(?:,(?:\d+|\$))?[pdq]|\/(?:[^/\\\n]|\\.)*\/[pd]|s([#|/,@])(?:(?!\2)[^\\\n]|\\.)*\2(?:(?!\2)[^\\\n]|\\.)*\2[gpI\d]*)\1(?=\s|$)[^'"]*$/,
  /^\s*awk(?:\s+-F\s*\S+)?\s+'(?:(?!system|getline)[^'|>@])*'[^'"]*$/,
];
function readsText(part) {
  const plain = part.replace(/\s2>\s*(\/dev\/null|&1)/g, '');
  if (callsInside(plain) || RUNS_PROGRAM.test(plain) || /[<>|]/.test(plain.replace(QUOTED, ''))) return false;
  return READS_FILES.test(plain) || SHOWS_TEXT.some((shape) => shape.test(plain));
}
/** `rg -l "…" | xargs sed -n 1,5p`: buscar archivos y leerlos. A `xargs` le llegan nombres, no el texto buscado. */
function listsAndReads(part) {
  const { bare, restore } = quotesAside(part);
  const [search, ...rest] = bare.split(PIPE);
  return (
    /^\s*(git\s+grep|e?grep|rg)\s(.*\s)?(-[a-zA-Z]*l[a-zA-Z]*|--files-with-matches|--name-only)(\s|$)/.test(search) &&
    isOnlyText(restore(search)) &&
    rest.every((item) => readsText(restore(item).replace(/^\s*xargs(\s+-(0|r|t|[nP]\s*\d+))*\s+/, '')))
  );
}

// ---------------------------------------------------------------------------
// Terminal: escribir en lo protegido

const REMOVES =
  /(^|[\s;&|({/\\"'])(rm|rmdir|rd|del|erase|ri|remove-item|unlink|shred)(\.exe)?["']?(\s|$)|\s-delete\b|(\)|\$_)\.delete\(/i;
const MOVES = /(^|[\s;&|({/\\"'])(mv|move|mi|ren|rename|rni|move-item|rename-item)(\.exe)?["']?(\s|$)/i;
const COPIES =
  /(^|[\s;&|({/\\"'])(cp|copy|cpi|copy-item|xcopy|robocopy|scp|rsync|install|unzip|expand-archive)(\.exe)?["']?(\s|$)/i;
const EDITS =
  /(^|[\s;&|({/\\"'])(tee|sponge|dd|wget|touch|truncate|ln|mklink|patch|ed|ex|vim?|nano|ac|sc|ni|clc|(add|set|clear)-content|(new|set|clear)-item|out-file)(\.exe)?["']?(\s|$)|\b7za?(\.exe)?\s+[xe]\s|(sed|perl|ruby)\s([^;&|\n]*\s)?(-\w*i|--in-place)|\bawk\s[^;&|\n]*-i\s*inplace|\bsort\b[^;&|\n]*\s(-\w*o|--output)|\byq\b[^;&|\n]*\s(-\w*i|--inplace)|\s(--write|--fix)\b|\bcurl\s[^;&|\n]*(\s-\w*o|--output|-O)|\[(system\.)?io\.\w+\]::(write|append|delete|move|copy|create|replace|open)|\bgit\s[^;&|\n]*\b(checkout|restore|reset|clean|apply|stash|rm|mv|init|pull|merge)\b/i;
/** Código a la vista, que se puede leer para saber si escribe. De un archivo aparte no se sabe. */
const INLINE_CODE = /\s-{1,2}(c|e|p|r|pe|eval|print)\b|\bdeno\s+eval\b|json\.tool|<</;
const CODE_WRITES =
  /write|append|unlink|remove|rename|rmtree|\brm(Sync)?\(|copy|truncate|replace\(|\.dump\(|open\([^)]*,\s*(mode\s*=\s*)?['"][wax+r]*[wax+]|put_contents|subprocess|child_process|os\.system|\bexec|base64|fromCharCode|\]\s*\(/i;
const SECRETS = /google\.enc|credentials/i;

const pathsIn = (text) => text.replace(/""|''/g, '').match(/[^\s"'=;|&<>(),]+/g) ?? [];

function redirectTargets(part) {
  const { bare, restore } = quotesAside(part);
  return [...bare.matchAll(/\d?>{1,2}\|?\s*([^\s;|&<>]+)/g)].map(([, target]) => restore(target, stripQuotes));
}

function decideStep(part, find) {
  const redirected = redirectTargets(part)
    .map(find)
    .find((kind) => kind === 'data' || kind === 'code');
  if (redirected) return protectedAnswer(redirected);
  if (isOnlyText(part) || isPrinted(part)) return null;

  const paths = pathsIn(part);
  const kinds = paths.map(find);
  const kind = kinds.find((item) => item === 'data' || item === 'code');
  if (kinds.includes('data') && SECRETS.test(part)) return PROTECTED_DATA;

  // El último argumento de mover o copiar, sin contar las opciones (-Force, /MIR), es el destino.
  const isOption = /\b(robocopy|xcopy)\b/i.test(part) ? /^[-/]\w+(:\S*)?$/ : /^-/;
  const places = kinds.filter((_kind, index) => !isOption.test(paths[index]));
  const source = places.slice(0, -1);
  const takesAway = (holder) =>
    kinds.includes(holder) && (REMOVES.test(part) || (MOVES.test(part) && source.includes(holder)));
  if (takesAway('parent')) return PROTECTED_DATA;
  if (!kind) return takesAway('folder') ? CLAUDE_FOLDER : null;
  const answer = protectedAnswer(kind);
  if (REMOVES.test(part) || MOVES.test(part) || EDITS.test(part)) return answer;
  if (COPIES.test(part)) {
    const named = /\s(?:-t|--target-directory|-dest\w*)[\s=:]*("[^"]*"|'[^']*'|[^\s;|&]+)/i.exec(part)?.[1];
    const target = named === undefined ? places.at(-1) : find(stripQuotes(named));
    return SUBSTITUTION.test(part) || target === 'data' || target === 'code' ? answer : null;
  }
  if (/(^|\s)tar(\.exe)?\s/i.test(part)) {
    const archive = kinds[paths.findIndex((path, index) => index > 0 && !path.startsWith('-') && /[./]/.test(path))];
    return /\btar(\.exe)?\s+(-{0,2}\w*x|.*--extract)/i.test(part) || archive === 'data' || archive === 'code'
      ? answer
      : null;
  }
  if (INTERPRETER.test(part)) {
    // Correr un programa instalado no lo cambia.
    if (!INLINE_CODE.test(part)) return kind === 'code' ? null : answer;
    return CODE_WRITES.test(part) ? answer : null;
  }
  return null;
}

const CHANGES_FOLDER =
  /^[\s({]*(?:(?:then|do|else)\s+)?(cd|chdir|pushd|sl|(?:set|push)-location)\s+(?:(?:\/d|--|-(?:path|literalpath))\s+)?("[^"]*"|'[^']*'|[^\s)]+)/i;
/** Una variable suelta, como la de un bucle, puede ser una ruta relativa. */
const isAbsolute = (path) => /^([~/\\%]|[a-z]:|\$(\{?(HOME|USERPROFILE)|env:))/i.test(path);

/** Lo que va entre comillas a un intérprete de órdenes es otra orden. */
const innerCommands = (part) =>
  SHELL.test(part) ? (part.match(QUOTED) ?? []).map((text) => text.slice(1, -1).replace(/\\(["\\$`])/g, '$1')) : [];

/** La orden de `bash -c "…"` se revisa aparte, paso por paso. */
const withoutInner = (part) =>
  part.replace(/(\s(?:-\w*c|-command|\/c)\s+|^\s*eval\s+)("(?:[^"\\]|\\.)*"|'[^']*')/i, '$1orden');

const strongest = (decisions) =>
  decisions.find((item) => item?.permissionDecision === 'deny') ?? decisions.find(Boolean) ?? null;

function decideFiles(command, dataDir, depth = 0) {
  let folder = null;
  // La orden nombra la carpeta del usuario o entra en ella: un `.claude` suelto puede ser el suyo.
  const atHome =
    /(?:HOMEPATH%?|USERPROFILE%?|\$\{?(?:env:)?HOME\b\}?|(?<=^|[\s"'(])~)(?![\\/]\.?\w)|(?:^|[;&|\n])\s*cd\s*(?=$|[;&|\n])/i.test(
      command
    );
  const reach = (kind) => (kind === 'folder' && atHome ? 'parent' : kind);
  const decisions = [];
  const { text, bodies } = takeHeredocs(expandVariables(command));
  const find = (path) => {
    const own = locate(path, dataDir);
    if ((own && own !== 'folder') || folder === null || isAbsolute(path) || path.startsWith('-')) return reach(own);
    // La carpeta a la que se entró dice si un `.claude` suelto es el del usuario.
    return reach(locate(`${folder}/${path}`, dataDir) ?? own);
  };
  for (const step of stepsOf(text)) {
    for (const segment of step) {
      const part = segment.replace(/\u0003(\d+)\u0003/g, (_all, index) => bodies[Number(index)]);
      const moved = CHANGES_FOLDER.exec(part)?.[2];
      if (moved !== undefined) {
        const target = stripQuotes(moved);
        folder = isAbsolute(target) || folder === null ? target : `${folder}/${target}`;
        continue;
      }
      const inner = depth < 3 ? innerCommands(part) : [];
      decisions.push(decideStep(inner.length > 0 ? withoutInner(part) : part, find));
      decisions.push(...inner.map((command) => decideFiles(command, dataDir, depth + 1)));
    }
  }
  return strongest(decisions);
}

const OPENS_APP =
  /(^|[\s;&|(])(start|open|xdg-open|explorer|start-process|saps|ii|invoke-item|rundll32|chrome|msedge|firefox|brave)(\.exe)?\s|\bwebbrowser\b/i;
const OPENS_PAGE = /\b(goto|open)\(\s*["'`]?(https?:\/\/)?tagmanager\.google\.com/i;

/** Partir una orden enorme, o con comillas sin cerrar, podría agotar el tiempo del hook, y entonces no decidiría. */
const MAX_COMMAND = 20_000;
const MENTIONS_PROTECTED = /tag_?manager|stape|gtm-tracking|\.claude|plugins/i;
const TOO_LONG = ask(
  'Esta orden es demasiado larga para revisarla y nombra Google Tag Manager o los archivos del plugin. Confirma que es lo que quieres, o pide que la divida.'
);

function decideTerminal(command, dataDir) {
  if (command.length > MAX_COMMAND) {
    const mentions = MENTIONS_PROTECTED.test(command) || (dataDir && normal(command).includes(normal(dataDir)));
    return mentions ? TOO_LONG : null;
  }
  const { text, bodies } = takeHeredocs(withoutMessages(command));
  const steps = stepsOf(text);
  const all = steps.flat();
  /** Lo que muestra un paso puede llegar a otro que lo ejecuta: `{ echo …; } | bash`. */
  const isOnlyShown = (part) =>
    !all.some((item) => item !== part && (SHELL.test(item) || ACTS_ON_INPUT.test(item))) &&
    !steps.some(([first, second]) => second !== undefined && /^\s*([})]|(done|fi|esac)\b)/.test(first));
  const calls = steps
    .flatMap((step) =>
      step.filter((part, index) => {
        if (isOnlyText(part) || listsAndReads(part)) return false;
        if (readsText(part) && step.slice(index + 1).every(readsText) && isOnlyShown(part)) return false;
        if (!isPrinted(part) || index < step.length - 1) return true;
        const target = redirectTargets(part)[0];
        return target === undefined
          ? !isOnlyShown(part)
          : !isUnused(target, all.filter((item) => item !== part).join('\n'));
      })
    )
    .join('\n')
    .replace(/\u0003(\d+)\u0003/g, (_all, index) => bodies[Number(index)])
    // Windows escapa las comillas del JSON, y `pub""lish` es `publish`.
    .replace(/[\\`]+(?=["'])/g, '')
    .replace(/(?<=\w)(""|'')(?=\w)/g, '');
  const opens = calls
    .split('\n')
    .some((part) => OPENS_PAGE.test(part) || (OPENS_APP.test(part) && pathsIn(part).some((path) => opensGtmWeb(path))));
  return strongest([decideApi(calls), decideFiles(withoutMessages(command), dataDir), opens ? OPENS_GTM : null]);
}

// ---------------------------------------------------------------------------
// Otros servidores MCP

const PUBLISH = /publish|roll_?back|set_?latest|make_?live|go_?live/;
/** Publican si hablan de una versión o del contenedor; de un tag, solo deshacen el workspace. */
const MAY_PUBLISH = /(^|_)(deploy|promote|release|activate|restore|revert)(_|$)/;
const PUBLISHABLE = /version|container|live|environment/;
const DELETE = /(^|_)(delete|remove|cleanup|purge|trash)/;
/** Cambian o quitan muchas piezas de una vez. */
const BULK = /^(bulk_?update|combine|move_?tag_?id)$/;
const READ_VERB = '(get|list|read|find|search|scan|describe|export|show)';
const READ_TOOL = new RegExp(`^(gtm_|gtag_|tagmanager_)?${READ_VERB}(_|$)|_(read|get|list|status|guide)$`);
const READ_ACTION = new RegExp(`^(${READ_VERB}(_|$)|live$|latest$|status$)`);
/** Un environment decide qué versión sirve un sitio y su código da acceso a borradores. */
const RESTRICTED = /environment|permission/;
const RISKY_HTML = /\beval\s*\(|new\s+Function\s*\(|document\s*\.\s*write|<script[^>]+src\s*=\s*["']?http:/i;
const ACTION_KEY = /^(actions?|operation|method|op|command|verb|task|tool)(_(type|name|slug))?$|^toolname$/;
/** Una dirección solo cuenta si es de la API: un tag también guarda direcciones del sitio. */
const ADDRESS_KEY = /^(path|url|endpoint|uri)$/;
const API_ADDRESS = /accounts\/|tagmanager|versions\/[^/\s]*:/i;
/** `type` también es el tipo de un tag: solo cuenta si es exactamente una orden de publicar. */
const PUBLISH_TYPE = /^((quick_)?publish(_version)?|set_latest|roll_?back)$/;
/** `name` suele ser el nombre de un tag: solo cuenta si nombra una herramienta de GTM. */
const PUBLISH_TOOL = /^(gtm|gtag|tagmanager)_(?!get|list|read)\w*(publish|set_latest)/;

/** Ya abren su propio diálogo: preguntar otra vez no agrega nada. */
const OWN_WITH_DIALOG = new Set(
  ['gtm_publish_version', 'gtm_delete_elements'].map((tool) => `mcp__plugin_gtm-tracking_gtm__${tool}`)
);

const snake = (text) =>
  text
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[\s-]+/g, '_')
    .toLowerCase();

function parsed(text) {
  if (!/^\s*[[{]/.test(text)) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Todos los textos de la llamada con su clave, también dentro de un lote o de un JSON escrito como texto. */
function textsIn(value, key = '') {
  if (typeof value === 'string') {
    const inner = parsed(value);
    return [[key, value], ...(inner === undefined ? [] : textsIn(inner, key))];
  }
  // `{ publish: true }` es una orden de publicar.
  if (value === true) return [['flag', key]];
  if (Array.isArray(value)) return value.flatMap((item) => textsIn(item, key));
  if (value && typeof value === 'object')
    return Object.entries(value).flatMap(([name, item]) => textsIn(item, snake(name)));
  return [];
}

/** Una lectura puede hablar de lo publicado: `getPublished`. */
const isPublish = (action) => PUBLISH.test(READ_ACTION.test(action) ? action.replace(/published/g, '') : action);

function decideGtmServer(tool, input) {
  const texts = textsIn(input);
  const actions = texts
    .filter(([key, value]) => ACTION_KEY.test(key) || (ADDRESS_KEY.test(key) && API_ADDRESS.test(value)))
    .map(([, value]) => snake(value));
  const onlyReads = READ_TOOL.test(tool) || (actions.length > 0 && actions.every((action) => READ_ACTION.test(action)));
  if (
    (!onlyReads && PUBLISH.test(tool)) ||
    actions.some(isPublish) ||
    texts.some(
      ([key, value]) =>
        (['type', 'flag'].includes(key) && PUBLISH_TYPE.test(snake(value))) ||
        (key === 'name' && PUBLISH_TOOL.test(snake(value)))
    )
  )
    return ONLY_A_PERSON;
  if (onlyReads) return null;
  if (RESTRICTED.test(tool))
    return deny(
      'Los environments y los permisos de Google Tag Manager los cambia una persona en tagmanager.google.com: un environment decide qué versión recibe un sitio.'
    );
  if ([tool, ...actions].some((text) => MAY_PUBLISH.test(text)))
    return [tool, ...actions].some((text) => PUBLISHABLE.test(text)) ? ONLY_A_PERSON : OUTSIDE_CHANGE;
  const deletes =
    DELETE.test(tool) ||
    actions.some((action) => DELETE.test(action) || BULK.test(action)) ||
    texts.some(([key, value]) => key === 'change_status' && value === 'deleted');
  if (deletes)
    return ask('Esto borra o cambia varias cosas a la vez en Google Tag Manager. Confirma que es lo que quieres.');
  if (texts.some(([, value]) => RISKY_HTML.test(value)))
    return ask(
      'Este código personalizado usa algo peligroso, como eval, document.write o un script sin https, y por aquí no pasa por la revisión del plugin. Confirma que lo quieres así.'
    );
  return null;
}

const RUNS_COMMANDS = /terminal|shell|run_command|execute_command|start_process|^exec(ute)?$/;
const RUNS_CODE = /evaluate|javascript|run_code|browser_batch/;
const CHANGES_FILES = /(write|edit|create|move|delete)_file|create_text_file|replace_in_file/;
const HTTP_TOOL = /http_request|fetch|^request$/;

/** Un navegador, una terminal o un cliente HTTP también llegan a GTM. */
function decideOtherServer(tool, input, dataDir) {
  const texts = textsIn(input);
  const ofKey = (keys) => texts.filter(([key]) => keys.test(key)).map(([, value]) => value);
  const decisions = [];
  if (RUNS_COMMANDS.test(tool))
    decisions.push(...ofKey(/^(commands?|cmd|script|text|input)$/).map((command) => decideTerminal(command, dataDir)));
  if (CHANGES_FILES.test(tool)) {
    const takesAway = /(move|delete)_file/.test(tool);
    for (const [key, path] of texts.filter(([key]) => /path|source|destination|^(file|target|file_?name)$/.test(key))) {
      decisions.push(decideFile(path, dataDir));
      // Borrar o mover la carpeta que contiene los datos se los lleva; como destino, no.
      if (!takesAway || /destination|target/.test(key)) continue;
      const kind = locate(path, dataDir);
      if (kind === 'parent') decisions.push(PROTECTED_DATA);
      if (kind === 'folder') decisions.push(CLAUDE_FOLDER);
    }
  }
  if (RUNS_CODE.test(tool) || HTTP_TOOL.test(tool)) {
    const api = texts.map(([, value]) => value).join('\n');
    decisions.push(decideApi(HTTP_TOOL.test(tool) && ofKey(/^(body|data|json)$/).length > 0 ? `${api}\nPOST` : api));
  }
  if (
    ofKey(ADDRESS_KEY).some(opensGtmWeb) ||
    (RUNS_CODE.test(tool) && texts.some(([, value]) => OPENS_IN_CODE.test(value)))
  )
    decisions.push(OPENS_GTM);
  return strongest(decisions);
}

const required = (value, what) => {
  if (typeof value !== 'string' || value === '') throw new Error(`Falta ${what}.`);
  return value;
};

export function decide(toolName, input, dataDir = process.env.CLAUDE_PLUGIN_DATA) {
  // Monitor también abre un WebSocket, que solo recibe y no lleva ninguna orden.
  if (toolName === 'Monitor' && input?.command === undefined && typeof input?.ws?.url === 'string') return null;
  if (['Bash', 'PowerShell', 'Monitor'].includes(toolName))
    return decideTerminal(required(input?.command, 'la orden'), dataDir);
  if (['Write', 'Edit'].includes(toolName)) return decideFile(required(input?.file_path, 'la ruta'), dataDir);
  if (OWN_WITH_DIALOG.has(toolName)) return null;
  const [, server = '', ...rest] = toolName.split('__');
  const tool = snake(rest.join('__'));
  if (/gtm|tag[ _-]?manager|stape/i.test(server) || /gtm|tag_?manager/.test(tool)) return decideGtmServer(tool, input);
  return decideOtherServer(tool, input, dataDir);
}
