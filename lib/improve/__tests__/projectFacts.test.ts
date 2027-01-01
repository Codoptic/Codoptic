import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { projectFacts } from '../projectFacts';
import { proposeNumberGoal } from '../propose';

// V2_J point 1a: the card's model is told the project's own commands and file names, as data, so it does not invent them.

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'improve-facts-'));
  await writeFile(path.join(dir, 'package.json'), JSON.stringify({ scripts: { bench: 'node bench.js', test: 'vitest run' } }));
  await writeFile(path.join(dir, 'Makefile'), 'all:\n\tcc main.c\n\nclean:\n\trm -f main\n');
  await writeFile(path.join(dir, 'bench.js'), 'console.log("ms: 120")');
  await mkdir(path.join(dir, 'node_modules'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('the project facts the card is given (V2_J point 1a)', () => {
  it('lists the package scripts, the Makefile targets and the top-level files, and leaves out node_modules', () => {
    const facts = projectFacts(dir);
    expect(facts).toContain('bench: node bench.js');
    expect(facts).toContain('make clean');
    expect(facts).toContain('bench.js');
    expect(facts).not.toContain('node_modules');
  });

  it('is given to the model as data, in the same marks as the sentence', async () => {
    let seen = '';
    await proposeNumberGoal('make the bench faster', async (_system, content) => {
      seen = content;
      return null;
    }, projectFacts(dir));
    expect(seen).toContain('bench: node bench.js');
    expect(seen).toContain('DATA>>>');
  });
});
