import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { projectChecks, projectFacts } from '../projectFacts';
import { proposeNumberGoal, withProjectChecks } from '../propose';

// the card's model is told the project's own commands and file names, as data, so it does not invent them.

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

describe('the project facts the card is given', () => {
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

describe('the check a card runs after each change', () => {
  const card = (settings: { command?: string; checksCommand?: string } = {}) => ({ reason: 'r', settings: { command: 'npm run bench', rule: { kind: 'line' as const, pattern: 'ms: (\\d+)' }, direction: 'lower' as const, ...settings } });
  const only = async (files: Record<string, string>) => {
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir);
    for (const [name, text] of Object.entries(files)) await writeFile(path.join(dir, name), text);
    return projectChecks(dir);
  };

  it('is the project\'s own tests when the card names none', () => {
    expect(withProjectChecks(card(), dir).settings.checksCommand).toBe('npm test');
    expect(withProjectChecks(card({ checksCommand: 'npm run check' }), dir).settings.checksCommand).toBe('npm run check');
    // The measure is the tests: they already have to pass for a number.
    expect(withProjectChecks(card({ command: 'npm test' }), dir).settings.checksCommand).toBeUndefined();
  });

  it('is nothing for a project without tests, so the card can say so', async () => {
    expect(await only({ 'package.json': JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }) })).toBeUndefined();
    expect(await only({ 'bench.py': 'print(1)' })).toBeUndefined();
    expect(await only({ 'go.mod': 'module x' })).toBe('go test ./...');
    expect(await only({ 'Cargo.toml': '[package]' })).toBe('cargo test');
  });
});
