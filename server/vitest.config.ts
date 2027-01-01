import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { defineConfig } from 'vitest/config';

const read = (path: string) => JSON.stringify(readFileSync(new URL(path, import.meta.url), 'utf8'));
// La versión publicada, no la fuente: es la que usa el plugin.
const sdk = JSON.parse(readFileSync(new URL('./src/config/sdk-release.json', import.meta.url), 'utf8')) as {
  version: string;
  file: string;
};
const finder = createRequire(import.meta.url).resolve('@medv/finder');

export default defineConfig({
  define: {
    __SDK_SOURCE__: read(`../sdk/releases/${sdk.version}/${sdk.file}`),
    __FINDER_SOURCE__: JSON.stringify(readFileSync(finder, 'utf8')),
    __PLUGIN_VERSION__: JSON.stringify('0.0.0-test'),
  },
  test: {
    setupFiles: ['./tests/setup.ts'],
    include: ['tests/**/*.test.ts'],
    // Solo corta una prueba colgada: las que escriben mucho en disco o abren git tardan más con el equipo ocupado.
    testTimeout: 120_000,
    hookTimeout: 120_000,
    maxWorkers: '50%',
  },
});
