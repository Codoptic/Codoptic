import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { extractImportGraph } from '../importGraph';

let root = '';
afterEach(() => rm(root, { recursive: true, force: true }));

describe('the import forms the graph follows', () => {
  it.each([
    ['a plain import', "import { a } from './a';", 'a.ts'],
    ['a side-effect import', "import './a';", 'a.ts'],
    ['a re-export', "export { a } from './a';", 'a.ts'],
    ['require', "const { a } = require('./a');", 'a.js'],
    ['a dynamic import', "const m = await import('./a');", 'a.ts'],
    ['a .js name for a TypeScript file', "import { a } from './a.js';", 'a.ts'],
  ])('%s', async (_name, line, target) => {
    root = await mkdtemp(path.join(os.tmpdir(), 'import-forms-'));
    await writeFile(path.join(root, target), 'module.exports = {};\n');
    await writeFile(path.join(root, 'main.ts'), `${line}\n`);
    const graph = await extractImportGraph(root, ['main.ts', target]);
    expect(graph.edges).toContainEqual({ from: 'main.ts', to: target, external: false });
  });
});
