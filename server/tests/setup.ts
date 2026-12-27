/** Cada archivo de prueba usa su propia carpeta de datos, que se borra al terminar. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach } from 'vitest';
import { setKeyProtectorForTests } from '../src/lib/crypto.js';

const root = mkdtempSync(join(tmpdir(), 'gtm-agent-test-'));
let count = 0;

beforeEach(() => {
  process.env.GTM_AGENT_DATA_DIR = join(root, String(count++));
  setKeyProtectorForTests({ protect: async (secret) => secret, unprotect: async (secret) => secret });
});

afterAll(() => rmSync(root, { recursive: true, force: true }));
