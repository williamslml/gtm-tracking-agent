/** Notas `.md`: se conserva lo que escribió la persona y nunca se sale de la carpeta. */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getProperty, registerProperty } from '../src/gtm/client.js';
import { dataPath } from '../src/lib/data-dir.js';
import {
  inertLine,
  listSections,
  parseTable,
  readSection,
  removeSection,
  renderTable,
  writeSectionTable,
} from '../src/store/markdown.js';
import {
  assertClientName,
  clientNotePath,
  clientPath,
  findConflictCopies,
  findNotesFolders,
  glossaryPath,
  ignoredClientFolders,
  listClients,
  notesRoot,
  reportsFolder,
  setNotesFolder,
  updateNote,
} from '../src/store/notes.js';
import {
  assertAlias,
  deletePropertyNote,
  findPropertyNote,
  listPropertyNotes,
  savePropertyNote,
} from '../src/store/properties.js';
import { reportPath } from '../src/store/reports.js';
import { readState, updateState } from '../src/store/state.js';
import { localDay } from '../src/store/today.js';

const register = (alias = 'sitio', client = 'Cliente', containerId = '20') =>
  registerProperty({ alias, client, accountId: '10', containerId, containerPublicId: 'GTM-AAA' });
const containersFile = (client = 'Cliente') => clientPath(client, 'containers.md');
const write = (file: string, text: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};

describe('tablas', () => {
  it('una celda vuelve igual aunque tenga barras, saltos o barras invertidas', () => {
    const rows = [
      ['a|b', 'línea 1\nlínea 2', 'C:\\ruta\\|x'],
      ['', 'solo', ''],
    ];
    expect(parseTable(renderTable({ headers: ['1', '2', '3'], rows }))).toEqual({ headers: ['1', '2', '3'], rows });
  });

  it.each(['\r', '\r\n', '\v', '\f', '\x85', '\u2028', '\u2029'])(
    'el salto %j dentro de una celda no parte la fila',
    (jump) => {
      const text = renderTable({ headers: ['a'], rows: [[`x${jump}## Falsa${jump}| y`]] });
      expect(text.split(/[\r\n\v\f\x85\u2028\u2029]/)).toHaveLength(3);
      expect(parseTable(text)!.rows).toEqual([['x\n## Falsa\n| y']]);
    }
  );

  it('una línea ajena queda en un renglón y no abre nada', () => {
    expect(inertLine('# T\n\n## Falsa <img src=x> [v](javascript:x)')).toBe(
      '\\# T ## Falsa ‹img src=x› [v] (javascript:x)'
    );
    for (const start of ['- a', '* a', '+ a', '```', '~~~', '===', '[x]: http://m.test'])
      expect(inertLine(start)).toBe(`\\${start}`);
    expect(inertLine('Página /a-b: 3 * 2')).toBe('Página /a-b: 3 * 2');
  });

  it('una celda no puede agregar secciones ni filas', () => {
    const text = writeSectionTable('# Nota\n', 'sitio', { headers: ['a'], rows: [['x\n## falsa\n| y |']] });
    expect(listSections(text)).toEqual(['sitio']);
    expect(parseTable(readSection(text, 'sitio')!)!.rows).toHaveLength(1);
  });

  it('solo cambia la tabla de su sección', () => {
    const before =
      '# Mío\n\nIntro\n\n## uno\n\nAntes de la tabla\n\n| a |\n|---|\n| 1 |\n\nDespués de la tabla\n\n## dos\n\n| a |\n|---|\n| 9 |\n';
    const after = writeSectionTable(before, 'uno', { headers: ['a'], rows: [['2']] });
    expect(after).toBe(before.replace('| 1 |', '| 2 |'));
    expect(removeSection(after, 'uno')).toBe('# Mío\n\nIntro\n\n## dos\n\n| a |\n|---|\n| 9 |\n');
  });

  it.each([
    ['separador de un guion', '| Concepto | Valor |\n| - | - |\n| a | 1 |'],
    ['alineado', '| Concepto | Valor |\n|:-|-:|\n| a | 1 |'],
    ['sin barras en los extremos', 'Concepto | Valor\n--- | ---\na | 1'],
  ])('lee y reemplaza una tabla válida: %s', (_name, table) => {
    const text = `# N\n\n## sitio\n\n${table}\n\nTexto propio\n`;
    expect(parseTable(text)).toEqual({ headers: ['Concepto', 'Valor'], rows: [['a', '1']] });
    const next = writeSectionTable(text, 'sitio', { headers: ['Concepto', 'Valor'], rows: [['a', '2']] });
    expect(next).toBe('# N\n\n## sitio\n\n| Concepto | Valor |\n|---|---|\n| a | 2 |\n\nTexto propio\n');
  });

  it('un bloque de código sin cerrar no esconde las secciones ni las duplica', () => {
    let text = '# N\n\n```\ncódigo\n\n## sitio\n\n| a |\n|---|\n| 0 |\n';
    for (const value of ['1', '2']) text = writeSectionTable(text, 'sitio', { headers: ['a'], rows: [[value]] });
    expect(listSections(text)).toEqual(['sitio']);
    expect(parseTable(readSection(text, 'sitio')!)!.rows).toEqual([['2']]);
  });

  it('no confunde un título dentro de un bloque de código', () => {
    const text = '## uno\n\n```\n## falsa\n```\n\n| a |\n|---|\n| 1 |\n';
    expect(listSections(text)).toEqual(['uno']);
    expect(writeSectionTable(text, 'uno', { headers: ['a'], rows: [['2']] })).toContain('## falsa\n```');
  });
});

describe('notas de contenedores', () => {
  it('conserva el texto, las secciones propias y los saltos de Windows', async () => {
    await register();
    const file = containersFile();
    const edited = `${readFileSync(file, 'utf8').replace('## sitio\n', '## sitio\n\nOjo: pedir permiso a Ana antes de publicar.\n')}\n## Mis apuntes\n\n- Llamar el lunes\n`;
    writeFileSync(file, edited.replace(/\n/g, '\r\n'));
    savePropertyNote({ ...findPropertyNote('sitio')!, baseUrl: 'https://nuevo.test' });
    const text = readFileSync(file, 'utf8');
    expect(text).toContain('Ojo: pedir permiso a Ana antes de publicar.');
    expect(text).toContain('## Mis apuntes\n\n- Llamar el lunes');
    expect((await getProperty('sitio')).baseUrl).toBe('https://nuevo.test');
    deletePropertyNote({ alias: 'sitio', client: 'Cliente' });
    expect(readFileSync(file, 'utf8')).toContain('- Llamar el lunes');
    expect(listPropertyNotes()).toEqual([]);
  });

  it.each([
    ['ANSI', 'latin1'],
    ['UTF-16', 'utf16le'],
  ] as const)('una nota guardada en %s no se lee ni se reescribe, y dice cómo arreglarla', async (_name, encoding) => {
    await register();
    const file = containersFile();
    const bytes = Buffer.from(`Señal de peñón\n${readFileSync(file, 'utf8')}`, encoding);
    writeFileSync(file, bytes);
    expect(() => findPropertyNote('sitio')).toThrow(/containers\.md.*UTF-8/s);
    await expect(register()).rejects.toThrow(/UTF-8/);
    expect(readFileSync(file).equals(bytes)).toBe(true);
  });

  it('conserva las filas y las columnas que la persona agregó a la tabla', async () => {
    await register();
    const file = containersFile();
    const text = readFileSync(file, 'utf8')
      .replace('| Concepto | Valor |', '| Concepto | Valor | Nota |')
      .replace('|---|---|', '|---|---|---|')
      .replace(/(\| Zona horaria \|[^\n]*)/, '| Contacto | Ana | por la tarde |\n$1')
      .replace(/(\| Contenedor \| GTM-AAA \|)/, '$1 el nuevo |');
    writeFileSync(file, text);
    for (const baseUrl of ['https://uno.test', 'https://dos.test'])
      savePropertyNote({ ...findPropertyNote('sitio')!, baseUrl });
    const next = readFileSync(file, 'utf8');
    expect(next.match(/\| Contacto \| Ana \| por la tarde \|/g)).toHaveLength(1);
    expect(next).toContain('| Contenedor | GTM-AAA | el nuevo |');
    expect(next).toContain('https://dos.test');
    expect(next).not.toContain('https://uno.test');
  });

  it('lee lo que la persona corrigió a mano y rechaza lo que no entiende', async () => {
    await register();
    const file = containersFile();
    const original = readFileSync(file, 'utf8');
    writeFileSync(file, original.replace(/\| Roles \|[^\n]*/, '| roles | Constructor, distribuidor |'));
    expect(findPropertyNote('sitio')!.roles).toEqual(['builder', 'tracking']);
    writeFileSync(file, original.replace(/\| Roles \|[^\n]*/, '| Roles | jefe |'));
    expect(() => findPropertyNote('sitio')).toThrow(/Roles dice "jefe"/);
    writeFileSync(file, original.replace(/\| ID interno \|[^\n]*/, '| ID interno | 20/../30 |'));
    expect(() => findPropertyNote('sitio')).toThrow(/ID válido/);
  });

  it.each([
    ['desconectada', true],
    ['Desconectado', true],
    ['conectada', false],
    ['', false],
  ])('el estado «%s» se entiende', async (written, disconnected) => {
    await register();
    const file = containersFile();
    writeFileSync(file, readFileSync(file, 'utf8').replace(/\| Estado \|[^\n]*/, `| Estado | ${written} |`));
    expect(findPropertyNote('sitio')!.disconnected).toBe(disconnected);
  });

  it('un estado que no se entiende no conecta la propiedad: se avisa', async () => {
    await register();
    const file = containersFile();
    writeFileSync(file, readFileSync(file, 'utf8').replace(/\| Estado \|[^\n]*/, '| Estado | de baja |'));
    expect(() => findPropertyNote('sitio')).toThrow(/Estado dice "de baja". Usa: conectado, desconectado/);
  });

  it('la misma propiedad en dos clientes es un error, no una elección al azar', async () => {
    await register();
    write(containersFile('Otro'), readFileSync(containersFile(), 'utf8'));
    expect(() => listPropertyNotes()).toThrow(/dos veces/);
  });

  it('una carpeta que no puede ser un cliente no impide leer los demás, y un enlace a otra carpeta cuenta', async () => {
    await register();
    mkdirSync(join(notesRoot(), 'x'.repeat(90)));
    const shared = dataPath('compartida', 'Acme');
    write(
      join(shared, 'containers.md'),
      readFileSync(containersFile(), 'utf8').replace('## sitio', '## acme').replace('| 20 |', '| 21 |')
    );
    symlinkSync(shared, join(notesRoot(), 'Acme'), 'junction');
    expect(listClients()).toEqual(['Acme', 'Cliente']);
    expect(ignoredClientFolders().map((path) => basename(path))).toEqual(['x'.repeat(90)]);
    expect(listPropertyNotes().map((note) => note.alias)).toEqual(['acme', 'sitio']);
  });

  it('una nota que no cambia no se reescribe, y la fecha se actualiza si cambia', () => {
    const file = dataPath('notas', 'x.md');
    const text = '# X\n\n| Última verificación |\n|---|\n| 2020-01-01 |\n';
    write(file, text);
    updateNote(file, '', (current) => current);
    expect(readFileSync(file, 'utf8')).toBe(text);
    updateNote(file, '', (current) => `${current}\nnuevo\n`);
    expect(readFileSync(file, 'utf8')).not.toContain('2020-01-01');
    // Como la deja un editor que alinea las tablas.
    write(file, '# X\n\n| Última verificación |\n| ------------------- |\n| 2020-01-01          |\n');
    updateNote(file, '', (current) => `${current}\nnuevo\n`);
    expect(readFileSync(file, 'utf8')).toContain(`| ${localDay()} `);
  });
});

describe('nombres peligrosos', () => {
  it.each([
    '..',
    '.',
    '../fuera',
    'a/b',
    'a\\b',
    'C:',
    'CON',
    'nul.txt',
    'com1',
    'LPT9',
    'fin.',
    '.oculto',
    '_reports',
    'a\0b',
    'a\nb',
    '',
    '   ',
    'x'.repeat(81),
    'que?',
    '<b>',
    'a|b',
  ])('no acepta %j como cliente', async (name) => {
    expect(() => assertClientName(name)).toThrow(/no sirve/);
    await expect(register('sitio', name)).rejects.toThrow();
    expect(existsSync(dataPath('notas')) ? readdirSync(dataPath('notas')) : []).toEqual([]);
  });

  it('un nombre nuevo no lleva punto y coma, pero la propiedad que ya lo tiene se sigue usando', async () => {
    expect(() => assertAlias('a;b')).toThrow(/punto y coma/);
    await register();
    const file = containersFile();
    writeFileSync(file, readFileSync(file, 'utf8').replace('## sitio', '## a;b'));
    savePropertyNote({ ...findPropertyNote('a;b')!, baseUrl: 'https://s.test' });
    expect(findPropertyNote('a;b')!.baseUrl).toBe('https://s.test');
  });

  it('acepta nombres normales con tildes', () => {
    expect(assertClientName(' Peñón & Cía 2 ')).toBe('Peñón & Cía 2');
  });

  it('la tilde guardada como en macOS y otras mayúsculas son el mismo cliente, en la carpeta que ya existe', async () => {
    const mac = 'Peñón'.normalize('NFD');
    await register('sitio', mac);
    await registerProperty({ alias: 'otra', client: 'PEÑÓN', accountId: '10', containerId: '21', baseUrl: null });
    expect(readdirSync(dataPath('notas'))).toEqual([mac]);
    expect([findPropertyNote('sitio')!.client, findPropertyNote('otra')!.client]).toEqual([mac, mac]);
  });

  it.each(['a,b', 'a|b', 'a\n## b', '# a', 'a·b', '', 'x'.repeat(61)])('no acepta %j como propiedad', (alias) => {
    expect(() => assertAlias(alias)).toThrow(/no sirve/);
  });

  it('el nombre de un informe quita las tildes sin partir la palabra', async () => {
    await register();
    expect(basename(reportPath('audit', 'Cliente', 'Peñón Perú'))).toBe(`audit_penon-peru_${localDay()}.md`);
  });

  it('el día es el del equipo, no el de Londres', () => {
    const zone = process.env.TZ;
    process.env.TZ = 'America/Lima';
    try {
      expect(localDay('2026-09-16T02:00:00.000Z')).toBe('2026-09-15');
      expect(localDay('2026-09-16T12:00:00.000Z')).toBe('2026-09-16');
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });

  it('un informe queda dentro del cliente, y no reemplaza al del mismo día', async () => {
    await register('..');
    const first = reportPath('audit', 'Cliente', '..');
    expect(dirname(first)).toBe(join(notesRoot(), 'Cliente', 'reports'));
    write(first, 'uno');
    const second = reportPath('audit', 'Cliente', '..');
    expect(second).not.toBe(first);
    expect(existsSync(join(notesRoot(), '_reports'))).toBe(false);
    expect(listClients()).toEqual(['Cliente']);
  });
});

describe('carpeta de notas', () => {
  it('tiene que existir y ser una ruta completa', () => {
    expect(() => setNotesFolder('relativa')).toThrow(/ruta completa/);
    expect(() => setNotesFolder(dataPath('no-existe'))).toThrow(/No existe/);
    write(dataPath('archivo'), '');
    expect(() => setNotesFolder(dataPath('archivo'))).toThrow(/No existe/);
  });

  it('si Drive está cerrado, falla en vez de empezar de cero en otro lugar', async () => {
    updateState((state) => void (state.notesFolder = dataPath('drive-cerrado')));
    expect(() => notesRoot()).toThrow(/No se encuentra la carpeta/);
    await expect(register()).rejects.toThrow(/No se encuentra la carpeta/);
    expect(existsSync(dataPath('drive-cerrado'))).toBe(false);
  });
});

describe('carpeta general workspace-gtm-tracking', () => {
  const folderAt = (...parts: string[]) => {
    const folder = dataPath(...parts);
    mkdirSync(folder, { recursive: true });
    return folder;
  };

  it('se busca en la unidad propia y en las compartidas, y solo entre lo que hay', () => {
    const mine = folderAt('drive', 'Mi unidad', 'workspace-gtm-tracking');
    const shared = folderAt('drive', 'Unidades compartidas', 'Equipo', 'workspace-gtm-tracking');
    const old = folderAt('drive', 'Shared drives', 'Antiguo', 'GTM Tracking Agent');
    folderAt('drive', 'Unidades compartidas', 'Vacia');
    const search = findNotesFolders([dataPath('drive')]);
    expect(search.found.sort()).toEqual([mine, shared].sort());
    expect(search.previous).toEqual([old]);
    expect(search.options).toContain(
      join(dataPath('drive'), 'Unidades compartidas', 'Vacia', 'workspace-gtm-tracking')
    );
    expect(search.options).toContain(mine);
  });

  it('si otra persona renombró la carpeta, este equipo la sigue', () => {
    const current = folderAt('drive', 'workspace-gtm-tracking');
    updateState((state) => void (state.notesFolder = dataPath('drive', 'GTM Tracking Agent')));
    expect(notesRoot()).toBe(current);
    expect(readState().notesFolder).toBe(current);
  });

  it.each(['GTM Tracking Agent', 'workspace-gtm-tracking'])(
    'con las dos carpetas a la vez se detiene, también si la elegida es %s',
    (chosen) => {
      write(join(folderAt('drive', 'GTM Tracking Agent'), 'glossary.md'), 'vieja');
      write(join(folderAt('drive', 'workspace-gtm-tracking'), 'glossary.md'), 'nueva');
      updateState((state) => void (state.notesFolder = dataPath('drive', chosen)));
      expect(() => notesRoot()).toThrow(/Hay dos carpetas de notas/);
    }
  );
});

describe('copias en conflicto de Google Drive', () => {
  it.each([
    'catalog (1).md',
    'catalog [Conflict].md',
    'catalog (conflicted copy 2026-01-01).md',
    'catalog (copia en conflicto).md',
  ])('con %s junto a la nota se detiene, lo dice y conserva las dos', (copy) => {
    write(clientPath('Cliente', 'catalog.md'), 'una');
    write(clientPath('Cliente', copy), 'otra');
    expect(() => clientNotePath('Cliente', 'catalog')).toThrow(copy);
    expect(findConflictCopies()).toEqual([clientPath('Cliente', copy)]);
    expect(readFileSync(clientPath('Cliente', copy), 'utf8')).toBe('otra');
    expect(readFileSync(clientPath('Cliente', 'catalog.md'), 'utf8')).toBe('una');
  });

  it('vale también para el vocabulario, y una nota propia de nombre parecido no cuenta', () => {
    write(join(notesRoot(), 'glossary.md'), 'a');
    write(join(notesRoot(), 'glossary viejo.md'), 'b');
    write(clientPath('Cliente', 'catalog-2.md'), 'c');
    expect(glossaryPath()).toBe(join(notesRoot(), 'glossary.md'));
    expect(findConflictCopies()).toEqual([]);
    write(join(notesRoot(), 'glossary (2).md'), 'd');
    expect(() => glossaryPath()).toThrow(/copia en conflicto/);
  });
});

describe('nombres anteriores de las notas', () => {
  const old = (...parts: string[]) => join(notesRoot(), ...parts);

  it('lo que ya había en _reports o _informes no se mueve ni se borra', () => {
    write(old('_informes', 'catalogo.md'), 'general');
    write(old('_reports', 'otro.md'), 'de todos');
    reportsFolder('Cliente');
    expect(readFileSync(old('_informes', 'catalogo.md'), 'utf8')).toBe('general');
    expect(readFileSync(old('_reports', 'otro.md'), 'utf8')).toBe('de todos');
    expect(listClients()).toEqual([]);
  });

  it('una carpeta con los nombres anteriores se renombra sola al usarla, sin tocar el contenido', () => {
    write(old('knowledge.md'), 'vocabulario');
    write(old('Cliente', 'knowledge', 'containers.md'), 'contenedores');
    write(old('Cliente', 'knowledge', 'catalogo.md'), 'catálogo');
    write(old('Cliente', 'knowledge', 'eventos.md'), 'parámetros');
    write(old('Cliente', 'knowledge', 'monitoreo.md'), 'vigilados');
    write(old('Cliente', 'knowledge', 'convenciones.md'), 'convenciones');
    write(old('Cliente', 'work', 'informes', 'auditoria.md'), 'informe');

    expect(readFileSync(glossaryPath(), 'utf8')).toBe('vocabulario');
    const read = (note: Parameters<typeof clientNotePath>[1]) => readFileSync(clientNotePath('Cliente', note), 'utf8');
    expect([read('containers'), read('catalog'), read('parameters'), read('monitoring'), read('conventions')]).toEqual([
      'contenedores',
      'catálogo',
      'parámetros',
      'vigilados',
      'convenciones',
    ]);
    expect(readdirSync(reportsFolder('Cliente'))).toEqual(['auditoria.md']);

    expect(readdirSync(notesRoot()).sort()).toEqual(['Cliente', 'glossary.md']);
    expect(readdirSync(old('Cliente')).sort()).toEqual([
      'catalog.md',
      'containers.md',
      'conventions.md',
      'monitoring.md',
      'parameters.md',
      'reports',
    ]);
    expect(listClients()).toEqual(['Cliente']);
  });

  it('con la nota anterior y la nueva a la vez se detiene, y no pierde ninguna', () => {
    write(old('Cliente', 'knowledge', 'catalogo.md'), 'vieja');
    write(old('Cliente', 'catalog.md'), 'nueva');
    expect(() => clientNotePath('Cliente', 'catalog')).toThrow(/Hay dos notas para lo mismo/);
    expect(readFileSync(old('Cliente', 'knowledge', 'catalogo.md'), 'utf8')).toBe('vieja');
    expect(readFileSync(old('Cliente', 'catalog.md'), 'utf8')).toBe('nueva');
  });

  it('no renombra lo que la persona guardó junto a las notas', () => {
    write(old('Cliente', 'knowledge', 'catalogo.md'), 'catálogo');
    write(old('Cliente', 'knowledge', 'apuntes.md'), 'míos');
    clientNotePath('Cliente', 'catalog');
    expect(readFileSync(old('Cliente', 'knowledge', 'apuntes.md'), 'utf8')).toBe('míos');
  });

  it('las propiedades de una carpeta anterior se siguen encontrando', async () => {
    await register('tienda');
    const current = clientNotePath('Cliente', 'containers');
    mkdirSync(old('Cliente', 'knowledge'), { recursive: true });
    writeFileSync(old('Cliente', 'knowledge', 'containers.md'), readFileSync(current, 'utf8'));
    rmSync(current);
    expect(listPropertyNotes().map((note) => note.alias)).toEqual(['tienda']);
    expect(existsSync(current)).toBe(true);
  });
});
