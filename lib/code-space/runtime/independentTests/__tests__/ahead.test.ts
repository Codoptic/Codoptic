import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CheckAhead } from '../ahead';
import { namesOffered, type Prepared } from '../tester';

let root: string;
let ledger: Map<string, { beforeContent: string; afterContent: string; existedBefore: boolean; deleted: boolean }>;
const write = async (file: string, text: string) => {
  await fs.writeFile(path.join(root, file), text);
  ledger.set(file, { beforeContent: '', afterContent: text, existedBefore: false, deleted: false });
};
const list = (names: string) => ({ names }) as Prepared;
const make = (prepare: () => Promise<Prepared | null>, more = {}) => new CheckAhead({ root, ledger, ...more } as never, { session: {} as never, prompt: 'Build it.', prepare: prepare as never });

describe('CheckAhead', () => {
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'ahead-'));
    ledger = new Map();
  });
  afterEach(() => fs.rm(root, { recursive: true, force: true }));

  it('never fails the run it helps, whatever the project holds', async () => {
    await write('todo.mjs', "#!/usr/bin/env node\nexport const add = (a, b) => a + b;\nconsole.log(process.argv[2]);\n");
    await write('package.json', '{ "type": "module" },');
    expect(await namesOffered(root, ['todo.mjs'])).toContain('add');
    const ahead = new CheckAhead({ root, ledger: { keys: () => { throw new Error('broken'); } } } as never, { session: {} as never, prompt: 'Build it.' });
    await expect(ahead.look()).resolves.toBeUndefined();
  });

  it('begins once the names stay the same, and hands over what it made for those names', async () => {
    const prepare = vi.fn(async () => list('double'));
    const ahead = make(prepare);
    await ahead.look();
    expect(prepare).not.toHaveBeenCalled();
    await write('double.mjs', 'export function double(n) { return n }\n');
    await ahead.look();
    await ahead.look();
    expect(prepare).not.toHaveBeenCalled();
    // The body changes, the names do not.
    await write('double.mjs', 'export function double(n) { return n * 2 }\n');
    await ahead.look();
    await ahead.look();
    const names = await namesOffered(root, ['double.mjs']);
    expect(await ahead.take(names)).toMatchObject({ names: 'double' });
    expect(prepare).toHaveBeenCalledTimes(1);
  });

  it('gives nothing for other names, and stops what was being made', async () => {
    let signal: AbortSignal | undefined;
    const ahead = make(vi.fn((input: { signal: AbortSignal }) => { signal = input.signal; return new Promise<null>(() => {}); }) as never);
    await write('double.mjs', 'export function double(n) { return n }\n');
    for (let turn = 0; turn < 3; turn += 1) await ahead.look();
    await vi.waitFor(() => expect(signal).toBeDefined());
    expect(await ahead.take('double triple')).toBeNull();
    expect(signal!.aborted).toBe(true);
  });

  it('a failure leaves the check to make its own list', async () => {
    const ahead = make(async () => { throw new Error('busy'); });
    await write('double.mjs', 'export function double(n) { return n }\n');
    for (let turn = 0; turn < 3; turn += 1) await ahead.look();
    expect(await ahead.take(await namesOffered(root, ['double.mjs']))).toBeNull();
  });

  it('does nothing when the points are agreed', async () => {
    const prepare = vi.fn(async () => null);
    const ahead = make(prepare, { agreedPoints: [{ id: 'P1' }] });
    await write('double.mjs', 'export function double(n) { return n }\n');
    for (let turn = 0; turn < 4; turn += 1) await ahead.look();
    expect(prepare).not.toHaveBeenCalled();
  });
});
