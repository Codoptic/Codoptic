import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { notYetTold } from '../othersWork';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';

// Tried live on 27 Dec 2026: a run took another run's functions for its own leftovers, and both reported success.

let root: string;
const start = 'export const add = (a, b) => a + b;\n\nexport const half = (n) => n / 2;\n';
beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-others-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root });
  await writeFile(path.join(root, 'util.mjs'), start);
  git('init', '-q');
  git('add', '.');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'start');
});
afterEach(() => rm(root, { recursive: true, force: true }));

const session = (sessionId: string, userRequest: string): CodeAgentContext => ({
  root, runId: `run-${sessionId}`, projectId: 'p', sessionId, userRequest, autonomy: 'full_access_local',
  emit: () => {}, emitRuntime: async () => {},
  ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
  registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
}) as unknown as CodeAgentContext;

const tools = new ToolExecutor();
let n = 0;
const call = (ctx: CodeAgentContext, name: string, input: Record<string, unknown>) => tools.execute({ id: `c${n++}`, name, input }, ctx);
const edit = (ctx: CodeAgentContext, search: string, replace: string) => call(ctx, 'edit_file', { edits: [{ path: 'util.mjs', search, replace, reason: 'r' }] });
const file = () => readFile(path.join(root, 'util.mjs'), 'utf8');
const MUL = 'export const mul = (a, b) => a * b;';

async function mulAddedByOther(): Promise<CodeAgentContext> {
  const other = session('other', 'Add mul to util.mjs');
  await call(other, 'read_file', { path: 'util.mjs' });
  await edit(other, 'export const half', `${MUL}\n\nexport const half`);
  expect(await file()).toContain(MUL);
  return session('mine', 'Add sub to util.mjs');
}

describe('two conversations in one folder', () => {
  it('says whose lines they are when the file is read', async () => {
    const mine = await mulAddedByOther();
    const read = await call(mine, 'read_file', { path: 'util.mjs' });
    expect(read.content).toContain('Another conversation is working in this folder');
    expect(read.content).toContain('Add mul to util.mjs');
    expect((await call(session('other', ''), 'read_file', { path: 'util.mjs' })).content).not.toContain('Another conversation');
  });

  it('holds an edit that takes them out, once', async () => {
    const mine = await mulAddedByOther();
    await call(mine, 'read_file', { path: 'util.mjs' });
    const held = await edit(mine, `${MUL}\n\n`, 'export const sub = (a, b) => a - b;\n\n');
    expect(held).toMatchObject({ isError: true, recoverable: true });
    expect(held.content).toContain(MUL);
    expect(await file()).toContain(MUL);
    expect((await edit(mine, `${MUL}\n\n`, 'export const sub = (a, b) => a - b;\n\n')).isError).toBeFalsy();
    expect(await file()).not.toContain(MUL);
  });

  it('holds a change of only their operator, once', async () => {
    const mine = await mulAddedByOther();
    await call(mine, 'read_file', { path: 'util.mjs' });
    expect((await edit(mine, 'a * b', 'a / b')).content).toContain('Held once');
    expect(await file()).toContain(MUL);
    expect((await edit(mine, 'a * b', 'a / b')).isError).toBeFalsy();
  });

  it('holds each line of theirs on its own: leave for one is not leave for the next', () => {
    const mine = session('mine', 'x');
    const found = (lines: string[]) => [{ file: 'util.mjs', session: 'other', request: '', lines }];
    expect(notYetTold(mine, found(['export const one = 1;']))).toHaveLength(1);
    expect(notYetTold(mine, found(['export const one = 1;']))).toHaveLength(0);
    expect(notYetTold(mine, found(['export const one = 1;', 'export const two = 2;']))[0]!.lines).toEqual(['export const two = 2;']);
  });

  it('does not hold an edit beside them, or one that only extends their line', async () => {
    const mine = await mulAddedByOther();
    await call(mine, 'read_file', { path: 'util.mjs' });
    expect((await edit(mine, 'export const half', 'export const sub = (a, b) => a - b;\n\nexport const half')).isError).toBeFalsy();
    expect((await edit(mine, MUL, 'export const mul = (a, b, c = 1) => a * b * c;')).isError).toBeFalsy();
  });

  it('puts them back when a command wipes them, and lets the second one through', async () => {
    const mine = await mulAddedByOther();
    const ran = await call(mine, 'run_command', { command: 'git checkout -- util.mjs' });
    expect(ran.content).toContain('Put back, because this command took out work that is not yours');
    expect(await file()).toContain(MUL);
    await call(mine, 'run_command', { command: 'git checkout -- util.mjs' });
    expect(await file()).toBe(start);
  });
});

describe('an export that disappears', () => {
  it('is said once, and not when it is only written another way', async () => {
    const mine = session('mine', 'Fix half');
    await call(mine, 'read_file', { path: 'util.mjs' });
    const listed = await edit(mine, 'export const half = (n) => n / 2;', 'const half = (n) => Math.floor(n / 2);\nexport { half };');
    expect(listed.content).not.toContain('no longer exports');
    const lost = await edit(mine, 'export { half };', 'export default half;');
    expect(lost.content).toContain('util.mjs no longer exports half');
    expect((await edit(mine, 'export default half;', 'export default half; // done')).content).not.toContain('no longer exports');
  });
});
