/**
 * Escribe las referencias de la skill principal que salen del código del servidor, y la de
 * configuración de eventos, que es la misma del SDK (`sdk/CONFIGURATION.md`).
 *   node scripts/generate-references.mjs           las escribe
 *   node scripts/generate-references.mjs --check   falla si están desactualizadas
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(root, 'server/src/gtm');
const target = join(root, 'plugin/skills/tracking/references/generated');

async function loadServerModules() {
  const { outputFiles } = await build({
    stdin: {
      contents: `export * from './platform-catalog.js'; export * from './native-triggers.js'; export * from './default-vocabulary.js';`,
      resolveDir: source,
      loader: 'ts',
    },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    logLevel: 'silent',
  });
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
}

/** Con más de 100 líneas, la página dice primero qué trae: quien lee solo el principio sabe qué le falta. */
function withIndex(text) {
  const titles = [...text.matchAll(/^## (.+)$/gm)].map((match) => `- ${match[1]}`);
  if (text.split('\n').length <= 100) return text;
  return text.replace(/\n## /, `\n## Índice\n\n${titles.join('\n')}\n\n## `);
}

/** Lo que solo hace falta cuando un evento usa pasos, condiciones o memoria: se lee aparte. */
const LOGIC_SECTIONS = ['Bloques de lógica', 'Datos entre páginas'];

/** La guía del SDK es la única fuente: el plugin la parte en dos y agrega dónde se usa ese objeto en sus herramientas. */
function sdkGuidePages() {
  const guide = readFileSync(join(root, 'sdk/CONFIGURATION.md'), 'utf8').replace(/\r\n/g, '\n');
  const intro = 'Es el objeto que recibe `window.tracker.registerEvent(...)`.';
  const [head, ...sections] = guide.trimEnd().split(/\n(?=## )/);
  const isLogic = (section) => LOGIC_SECTIONS.some((title) => section.startsWith(`## ${title}\n`));
  if (!head.includes(intro) || sections.filter(isLogic).length !== LOGIC_SECTIONS.length)
    throw new Error(
      'sdk/CONFIGURATION.md cambió su primera frase o sus títulos. Revisa scripts/generate-references.mjs.'
    );
  const notice = '<!-- Generado desde sdk/CONFIGURATION.md. No lo edites a mano. -->';
  const where =
    'Es el objeto que recibe `window.tracker.registerEvent(...)`, y el mismo que se manda en `browser_preview_event_config` y en `qaSpec.eventConfig`. Los bloques de lógica están en [event-logic.md](event-logic.md).';
  return {
    'event-config.md': withIndex(
      `${[notice, '', head.replace(intro, where), ...sections.filter((item) => !isLogic(item))].join('\n').trimEnd()}\n`
    ),
    'event-logic.md': `${[notice, '', '# Lógica de un evento del SDK', '', 'Continúa [event-config.md](event-config.md).', '', ...sections.filter(isLogic)].join('\n').trimEnd()}\n`,
  };
}

const code = (value) => `\`${value}\``;
const cell = (value) =>
  String(value)
    .replace(/\|/g, '\\|')
    .replace(/\s*\n\s*/g, ' ');
const table = (headers, rows) =>
  [headers, headers.map(() => '---'), ...rows].map((row) => `| ${row.map(cell).join(' | ')} |`).join('\n');
const page = (title, intro, ...blocks) =>
  withIndex(
    `${['<!-- Generado por scripts/generate-references.mjs. No lo edites a mano. -->', `# ${title}`, intro, ...blocks].join('\n\n')}\n`
  );

const ID_PREFIX = { measurement: '`G-`', ads: '`AW-`', floodlight: '`DC-`' };

function platformsPage(m) {
  const template = (spec, role) => {
    const ref = m.galleryRefFor(spec, role);
    return ref
      ? `${code(`${ref.owner}/${ref.repository}`)}${ref.sha ? ` (revisión fija ${code(ref.sha.slice(0, 8))})` : ''}`
      : 'no usa';
  };
  const how = (type) => (type && type !== 'gallery' ? code(type) : '`gallery`');
  const bases = m.PLATFORM_CATALOG.map((spec) => [
    spec.label,
    code(spec.id),
    [spec.base, ...(spec.extraBases ?? [])]
      .filter((base) => base && base.requirement !== 'none')
      .map((base) => `«${base.nameHint}» (${how(base.tagType)})`)
      .join(' y ') || 'no lleva',
    ID_PREFIX[spec.base?.idKind] ?? '',
    spec.events.map((event) => how(event.tagType)).join(' o ') || 'no tiene',
    spec.base?.kind === 'gallery'
      ? m.baseHasOwnGalleryTemplate(spec)
        ? `base ${template(spec, 'base')}; eventos ${template(spec, 'event')}`
        : template(spec, 'event')
      : 'no usa',
  ]);
  const details = m.PLATFORM_CATALOG.map((spec) => {
    const inputs = m.PLATFORM_INPUTS[spec.id];
    const naming = m.PLATFORM_NAMING[spec.id];
    const quality = m.PLATFORM_QUALITY_PARAMS[spec.id];
    const list = (items) =>
      items
        .map(
          (input) =>
            `${input.label}${input.required ? '' : ' (opcional)'}, formato ${code(input.hint.replace(/^Ej: /, ''))}`
        )
        .join('; ') || 'nada';
    return [
      `### ${spec.label} (${code(spec.id)})`,
      [
        `- Datos para la base: ${list(inputs.filter((input) => !input.forEvents))}.`,
        ...(inputs.some((input) => input.forEvents)
          ? [`- Datos por cada evento: ${list(inputs.filter((input) => input.forEvents))}.`]
          : []),
        `- Nombre del evento en el tag: ${m.describeEventNameMode(spec.id)}`,
        ...(spec.events.length > 0
          ? [`- Prefijo del nombre del tag: ${code(naming.tagPrefix)}. Eventos propios en ${naming.eventNaming}.`]
          : []),
        ...(quality.note ? [`- ${quality.note}`] : []),
      ].join('\n'),
      ...(quality.params.length > 0
        ? [
            table(
              ['Campo de calidad', 'Para qué', 'Dato que lo alimenta'],
              quality.params.map((param) => [param.field, param.what, code(param.dataLayerHint)])
            ),
          ]
        : []),
    ].join('\n\n');
  });
  return page(
    'Plataformas de destino',
    'Base, plantilla, datos y nombres de cada plataforma. Todas las bases se activan en Initialization. `gallery` es el valor de `type`: el tipo real lo resuelve el servidor. Los campos de calidad se usan solo si el evento ya trae ese dato.',
    table(
      [
        'Plataforma',
        '`platform`',
        'Base (`type`)',
        'Prefijo del ID',
        '`type` de los eventos',
        'Plantilla de la galería',
      ],
      bases
    ),
    'El `platform` `custom` es solo la convención para una plataforma que no está en la lista: no se conecta con `gtm_connect_platform` y su tag es de tipo `html`.',
    '## Detalle',
    ...details
  );
}

function nativeEventsPage(m) {
  const label = (id) => `${m.getPlatformSpec(id).label} (${code(id)})`;
  const entries = Object.entries(m.PLATFORM_NATIVE_EVENTS);
  return page(
    'Eventos nativos de cada plataforma',
    'Nombres exactos que reconoce cada plataforma, con sus mayúsculas. Si uno representa la acción, úsalo en vez de crear uno propio.',
    ...entries
      .filter(([, events]) => events.length > 0)
      .map(([id, events]) => `## ${label(id)}\n\n${events.map(code).join(', ')}`),
    `## Sin lista de nombres\n\n${entries
      .filter(([, events]) => events.length === 0)
      .map(([id]) => `- ${label(id)}: ${m.describeEventNameMode(id)}`)
      .join('\n')}`
  );
}

/** Un ejemplo mínimo por tipo nativo; el propio validador del servidor confirma que es válido. */
const selector = (variable, value) => [
  {
    type: 'cssSelector',
    parameter: [
      { type: 'template', key: 'arg0', value: variable },
      { type: 'template', key: 'arg1', value },
    ],
  },
];
/** @type {Record<string, [use: string, fields: object]>} */
const TRIGGER_EXAMPLES = {
  click: ['Clic en cualquier elemento', { filter: selector('{{Click Element}}', '.cta-comprar, .cta-comprar *') }],
  linkClick: [
    'Clic en un enlace que navega',
    { filter: selector('{{Click Element}}', 'a.cta, a.cta *'), waitForTags: true, checkValidation: true },
  ],
  formSubmission: [
    'Envío de un formulario',
    { filter: selector('{{Form Element}}', 'form#contacto'), checkValidation: true },
  ],
  elementVisibility: [
    'Un elemento aparece en pantalla',
    {
      elementVisibility: {
        selectorType: 'css',
        selector: '.mensaje-gracias',
        firingFrequency: 'once',
        minPercentVisible: 50,
        observeDomChanges: true,
      },
    },
  ],
  scrollDepth: ['Desplazamiento de la página', { scrollDepth: { verticalPercentages: [25, 50, 75, 90] } }],
  historyChange: ['Navegación sin recarga', {}],
  timer: ['Tiempo en la página', { timer: { intervalMs: 30000, limit: 1 } }],
};

function triggersPage(m) {
  const map =
    /NATIVE_TRIGGER_TYPES[^=]*=\s*\{([^}]*)\}/.exec(readFileSync(join(source, 'native-triggers.ts'), 'utf8'))?.[1] ??
    '';
  const known = [...new Set([...map.matchAll(/:\s*'(\w+)'/g)].map((match) => match[1]))].sort();
  const documented = Object.keys(TRIGGER_EXAMPLES).sort();
  if (known.join() !== documented.join()) {
    throw new Error(
      `Los tipos nativos cambiaron. En el código: ${known.join(', ')}. Con ejemplo: ${documented.join(', ')}.`
    );
  }
  const rows = Object.entries(TRIGGER_EXAMPLES).map(([type, [use, fields]]) => {
    const config = { name: use, type, ...fields };
    m.assertValidTriggerConfig(config, 'create');
    return [code(type), use, code(JSON.stringify(fields))];
  });
  return page(
    'Triggers nativos y variables integradas',
    'Valores de `config` para `gtm_create_trigger`. Los ejemplos pasan la validación del servidor; cambia el selector por el que devolvió la herramienta.',
    table(['`type`', 'Uso', 'Campos de ejemplo'], rows),
    `## Condiciones\n\nTipos válidos en \`filter\` y \`autoEventFilter\`: ${[...m.CONDITION_TYPES].map(code).join(', ')}.\n\n\`autoEventFilter\`, \`waitForTags\` y \`checkValidation\` dependen del tipo: el servidor avisa si no corresponden.`,
    `## Variables integradas admitidas\n\n${Object.keys(m.BUILT_IN_VARIABLES)
      .map((name) => code(`{{${name}}}`))
      .join(', ')}.`
  );
}

function knowledgePage(m) {
  const events = (level) =>
    table(
      ['Evento', 'Qué mide', 'Parámetros'],
      m.DEFAULT_EVENTS.filter((event) => event.protectionLevel === level).map((event) => [
        code(event.name),
        event.description,
        event.parameters
          .map((param) => `${code(m.parameterName(param))}${m.isOptionalParameter(param) ? ' (opcional)' : ''}`)
          .join(', ') || 'ninguno',
      ])
    );
  return page(
    'Convención por defecto de eventos y parámetros',
    'Nombres y parámetros que usa el plugin cuando la persona no da los suyos y ni Knowledge ni las convenciones del cliente tienen uno propio. No se guarda en las notas. `gtm_get_knowledge` la devuelve en `defaults`.',
    `## Ecommerce de GA4\n\nNombre y parámetros fijos.\n\n${events('ecommerce')}`,
    `## Estándar de GA4\n\n${events('standard')}`,
    `## Personalizados\n\n${events('custom')}`,
    `## Parámetros\n\n${table(
      ['Parámetro', 'Qué es', 'Tipo'],
      m.DEFAULT_PARAMETERS.map((param) => [code(param.name), param.description, param.type ?? ''])
    )}`
  );
}

const modules = await loadServerModules();
const pages = {
  'platforms.md': platformsPage(modules),
  'native-events.md': nativeEventsPage(modules),
  'triggers.md': triggersPage(modules),
  'default-events.md': knowledgePage(modules),
};

const guidePages = sdkGuidePages();

if (process.argv.includes('--check')) {
  const read = (name) => {
    try {
      return readFileSync(join(target, name), 'utf8').replace(/\r\n/g, '\n');
    } catch {
      return null;
    }
  };
  let extra = [];
  try {
    extra = readdirSync(target).filter((name) => !(name in pages));
  } catch {
    // Sin carpeta, todas las páginas figuran como desactualizadas.
  }
  const stale = [
    ...Object.keys(pages).filter((name) => read(name) !== pages[name]),
    ...extra,
    ...Object.keys(guidePages).filter((name) => read(`../${name}`) !== guidePages[name]),
  ];
  if (stale.length > 0) {
    console.error(`Referencias desactualizadas: ${stale.join(', ')}. Ejecuta node scripts/generate-references.mjs.`);
    process.exit(1);
  }
  console.log('Referencias al día.');
} else {
  mkdirSync(target, { recursive: true });
  // La carpeta es solo generada: lo que ya no sale del código sobra.
  for (const name of readdirSync(target)) if (!(name in pages)) rmSync(join(target, name), { recursive: true });
  for (const [name, content] of Object.entries(pages)) writeFileSync(join(target, name), content);
  for (const [name, content] of Object.entries(guidePages)) writeFileSync(join(target, '..', name), content);
  console.log(`Referencias escritas: ${[...Object.keys(pages), ...Object.keys(guidePages)].join(', ')}.`);
}
