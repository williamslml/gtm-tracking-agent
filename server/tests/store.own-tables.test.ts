/** Lo que la persona agrega dentro de una sección (otra tabla, columnas, celdas de más) sobrevive a cada escritura. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { describe, expect, it } from 'vitest';
import { saveDescription } from '../src/catalog/descriptions.js';
import { changeWatchlist, readWatchlist } from '../src/ga4/watchlist.js';
import { registerProperty, updateProperty } from '../src/gtm/client.js';
import { correctionsOf, CORRECTIONS, SCOPE, scopeChoicesOf } from '../src/gtm/client-notes.js';
import { listKnowledge, saveKnowledgeEvent } from '../src/gtm/knowledge.js';
import { readRequest, writeRequest, type Request } from '../src/requirements/note.js';
import { readSectionTable, removeSection, writeSectionTable } from '../src/store/markdown.js';
import { clientPath, glossaryPath } from '../src/store/notes.js';
import { findPropertyNote } from '../src/store/properties.js';

const property = { alias: 'sitio', client: 'Cliente' };
const read = (name: string) => readFileSync(clientPath('Cliente', name), 'utf8');
const write = (file: string, text: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const OWN = '| Contacto | Teléfono |\n|---|---|\n| Rosa | anexo 12 |';

describe('la tabla del plugin', () => {
  const HEADERS = ['Evento', 'Por qué importa'];
  const table = '| Evento | Por qué importa |\n|---|---|\n| `purchase` | ventas |';

  it.each([
    ['otra tabla antes', `${OWN}\n\n${table}`, [['`purchase`', 'ventas']]],
    ['un ejemplo en un bloque de código antes', `\`\`\`\n${table}\n\`\`\`\n\n${table}`, [['`purchase`', 'ventas']]],
    ['solo otra tabla', OWN, undefined],
    ['sin la línea de guiones', table.replace('|---|---|\n', ''), [['`purchase`', 'ventas']]],
    [
      'una columna al medio',
      '| Evento | Nota | Por qué importa |\n|---|---|---|\n| a | mía | x |',
      [['a', 'x', 'mía']],
    ],
    ['un título cambiado', '| Evento | Motivo |\n|---|---|\n| a | x |', [['a', 'x']]],
    [
      'una celda de más',
      '| Evento | Por qué importa |\n|---|---|\n| a | x | ojo |\n| b | y |',
      [
        ['a', 'x', 'ojo'],
        ['b', 'y', ''],
      ],
    ],
  ])('se encuentra con %s', (_name, body, rows) => {
    expect(readSectionTable(`# N\n\n## sitio\n\n${body}\n`, 'sitio', HEADERS)?.rows).toEqual(rows);
  });

  it('se reemplaza en su lugar y no toca las otras, ni siquiera si falta', () => {
    const next = { headers: HEADERS, rows: [['b', 'y']] };
    const rendered = '| Evento | Por qué importa |\n|---|---|\n| b | y |';
    expect(writeSectionTable(`## sitio\n\n${OWN}\n\n${table}\n\nTexto\n`, 'sitio', next)).toBe(
      `## sitio\n\n${OWN}\n\n${rendered}\n\nTexto\n`
    );
    expect(writeSectionTable(`## sitio\n\n${OWN}\n`, 'sitio', next)).toBe(`## sitio\n\n${OWN}\n\n${rendered}\n`);
  });

  it('un título de primer nivel cierra la sección: quitarla no borra lo que sigue', () => {
    expect(removeSection(`# N\n\n## sitio\n\n${table}\n\n# De Rosa\n\nNo perder.\n`, 'sitio')).toBe(
      '# N\n\n# De Rosa\n\nNo perder.\n'
    );
  });
});

it('monitoring.md conserva las columnas, las filas a medias y la otra tabla', () => {
  write(
    clientPath('Cliente', 'monitoring.md'),
    `## sitio\n\n${OWN}\n\n| Evento | Por qué importa | Responsable |\n|---|---|---|\n| purchase | ventas | Rosa |\n| viejo | x | Luis |\n|  | falta decidir | Eva |\n`
  );
  expect(changeWatchlist(property, [{ eventName: 'lead', reason: 'contactos' }], ['viejo'])).toEqual([
    { eventName: 'purchase', reason: 'ventas' },
    { eventName: 'lead', reason: 'contactos' },
  ]);
  expect(read('monitoring.md')).toBe(
    `## sitio\n\n${OWN}\n\n| Evento | Por qué importa | Responsable |\n|---|---|---|\n| purchase | ventas | Rosa |\n|  | falta decidir | Eva |\n| \`lead\` | contactos |  |\n`
  );
  // Sin motivo nuevo se conserva el que ya tenía.
  changeWatchlist(property, [{ eventName: 'purchase' }], []);
  expect(readWatchlist(property)[0]).toEqual({ eventName: 'purchase', reason: 'ventas' });
});

it('parameters.md conserva las columnas de la persona al describir otro parámetro o el mismo', () => {
  write(
    clientPath('Cliente', 'parameters.md'),
    '## sitio\n\n| Evento | Parámetro | Descripción | Origen |\n|---|---|---|---|\n| purchase | value | total | backend |\n'
  );
  saveDescription('Cliente', 'sitio', 'lead', 'id', 'el código');
  saveDescription('Cliente', 'sitio', 'purchase', 'value', 'total sin impuestos');
  expect(readSectionTable(read('parameters.md'), 'sitio', ['Evento', 'Parámetro', 'Descripción'])).toEqual({
    headers: ['Evento', 'Parámetro', 'Descripción', 'Origen'],
    rows: [
      ['`lead`', '`id`', 'el código', ''],
      ['`purchase`', '`value`', 'total sin impuestos', 'backend'],
    ],
  });
});

it('containers.md conserva la celda de más y encuentra la propiedad con una columna al medio o sin guiones', async () => {
  await registerProperty({ ...property, accountId: '10', containerId: '20', baseUrl: 'https://a.test' });
  const file = clientPath('Cliente', 'containers.md');
  const original = read('containers.md');
  writeFileSync(file, original.replace('| https://a.test |', '| https://a.test | cambia en enero |'));
  await updateProperty('sitio', { description: 'Web' });
  expect(read('containers.md')).toContain('| Sitio | https://a.test | cambia en enero |');

  for (const table of [
    '| Nota | Concepto | Valor |\n|---|---|---|\n| x | ID de cuenta | 10 |\n|  | ID interno | 20 |',
    '| Concepto | Valor |\n| ID de cuenta | 10 |\n| ID interno | 20 |',
  ]) {
    writeFileSync(file, `## sitio\n\n${table}\n`);
    expect(findPropertyNote('sitio')).toMatchObject({ accountId: '10', containerId: '20' });
  }
});

it('el pedido de un requerimiento se lee aunque la persona ponga otra tabla antes, y no la pisa', () => {
  const request: Request = {
    title: 'Uno',
    date: '2026-01-01',
    ticket: 'T-1',
    requestedBy: 'Ana',
    routes: ['/a'],
    status: 'Publicado',
  };
  const text = writeRequest('# Uno\n', request).replace('## Pedido\n', `## Pedido\n\n${OWN}\n`);
  expect(readRequest(text)).toEqual(request);
  expect(writeRequest(text, request)).toBe(text);
});

it('glossary.md lee y escribe en su tabla aunque haya otra antes', async () => {
  await saveKnowledgeEvent({ name: 'reserva_mesa', description: 'Reserva' });
  writeFileSync(glossaryPath(), readFileSync(glossaryPath(), 'utf8').replace('## Eventos\n', `## Eventos\n\n${OWN}\n`));
  await saveKnowledgeEvent({ name: 'pide_carta', description: 'Carta' });
  expect((await listKnowledge()).events.map((event) => event.name)).toEqual(['reserva_mesa', 'pide_carta']);
  expect(readFileSync(glossaryPath(), 'utf8')).toContain(OWN);
});

it('las correcciones y el alcance del cliente se leen de su tabla, no de la primera', () => {
  const text = `## ${CORRECTIONS}\n\n${OWN}\n\n| Fecha | Propiedad | Corrección | Motivo |\n|---|---|---|---|\n| 2026-01-01 | sitio | usar snake_case | acuerdo |\n\n## ${SCOPE}\n\n${OWN}\n\n| Tipo | Valor |\n|---|---|\n| Producción | sitio |\n`;
  expect(correctionsOf(text)).toMatchObject([{ propertyAlias: 'sitio' }]);
  expect(scopeChoicesOf(text).production).toEqual(['sitio']);
});
