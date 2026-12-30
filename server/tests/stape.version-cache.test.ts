/** La versión guardada en disco: de ella sale lo que muestra el diálogo de publicar. */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { dataPath } from '../src/lib/data-dir.js';
import { createVersionCache } from '../src/stape/version-cache.js';

const version = { containerVersionId: '7', tag: [{ tagId: '1', name: 'GA4 compra' }] };
const file = () => dataPath('gtm-versions', readdirSync(dataPath('gtm-versions'))[0]!);

it('sirve al próximo arranque, y solo con la misma huella', async () => {
  await createVersionCache(true).write('1/2/7', 'huella', version);
  expect(await createVersionCache(true).read('1/2/7', 'huella')).toEqual(version);
  expect(await createVersionCache(true).read('1/2/7', 'otra')).toBeNull();
  expect(readFileSync(file(), 'utf8')).not.toContain('GA4 compra');
});

it('dos escrituras a la vez no dejan restos', async () => {
  const cache = createVersionCache(true);
  await Promise.all([1, 2, 3].map(() => cache.write('1/2/7', 'huella', version)));
  expect(readdirSync(join(dataPath('gtm-versions')))).toHaveLength(1);
});

it('un archivo cambiado a mano, dañado o de antes se descarta y se puede volver a guardar', async () => {
  await createVersionCache(true).write('1/2/7', 'huella', version);
  const saved = readFileSync(file(), 'utf8');
  const forged = JSON.stringify({ fingerprint: 'huella', version: { containerVersionId: '7', tag: [] } });
  for (const text of [forged, saved.slice(0, -8), '', 'null']) {
    writeFileSync(file(), text);
    expect(await createVersionCache(true).read('1/2/7', 'huella')).toBeNull();
  }
  await createVersionCache(true).write('1/2/7', 'huella', version);
  expect(await createVersionCache(true).read('1/2/7', 'huella')).toEqual(version);
});
