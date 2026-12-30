import { describe, expect, it } from 'vitest';
import { nodeProblem } from '../src/lib/node-version.js';

describe('nodeProblem', () => {
  it.each(['22.1.0', '22.12.0', '24.0.0'])('%s sirve', (version) => expect(nodeProblem(version)).toBeNull());
  it.each(['16.20.2', '20.19.0', '22.0.0'])('%s dice cuál instalar', (version) => {
    expect(nodeProblem(version)).toMatch(/necesita Node 22\.1 .*nodejs\.org/);
    expect(nodeProblem(version)).toContain(version);
  });
});
