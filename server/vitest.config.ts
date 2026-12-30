import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { defineConfig } from 'vitest/config';

const read = (path: string) => JSON.stringify(readFileSync(new URL(path, import.meta.url), 'utf8'));
const finder = createRequire(import.meta.url).resolve('@medv/finder');

export default defineConfig({
  define: {
    __SDK_SOURCE__: read('../sdk/tracking-sdk.js'),
    __FINDER_SOURCE__: JSON.stringify(readFileSync(finder, 'utf8')),
    __PLUGIN_VERSION__: JSON.stringify('0.0.0-test'),
  },
  test: {
    setupFiles: ['./tests/setup.ts'],
    include: ['tests/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    maxWorkers: '50%',
  },
});
