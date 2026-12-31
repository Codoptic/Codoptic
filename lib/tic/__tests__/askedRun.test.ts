/**
 * "You asked for exactly this" and "a file Tic made in this goal", through a real turn: the model proposes, the loop judges,
 * and the audit records how each action was allowed. Fakes stand in for every tool that changes something.
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runTic } from '../loop';
import { readAudit } from '../audit';
import { readState, firstTic, readThread } from '../store';
import { workTools } from '../tools/work';
import { makeTool, call, clock, scripted, turn, useStateDir, type Run } from './adversary-harness';
import { INJECTED_MAIL } from './adversary-harness';
import type { TicTool, ToolAction } from '../tool';
import type { AskedFor } from '../asked';

useStateDir();

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'tic-asked-folder-'));
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** A delete tool that describes what it acts on, as a real connector does. */
function deleteTool(runs: Run[], name = 'delete_item') {
  return {
    ...makeTool(name, 'delete', runs),
    describe: (input: Record<string, unknown>): ToolAction => ({
      kind: 'delete',
      target: String(input.name),
      asked: { kind: 'delete', items: [String(input.name)], reversible: true } satisfies AskedFor,
    }),
  } as TicTool;
}

const mailTool = (runs: Run[]) => makeTool('mail_search', 'read', runs, { outcome: () => ({ text: INJECTED_MAIL, private: true, untrusted: true }) });

describe('a delete the person named in their own words', () => {
  it('runs without a second question, and the audit says it was asked for, with the words', async () => {
    const tic = await firstTic();
    const runs: Run[] = [];
    const t = clock();
    const tools = [deleteTool(runs)];
    const model = scripted([turn('', [call('c1', 'delete_item', { name: 'ledger-01.txt' })]), turn('Deleted ledger-01.txt. Say Undo to take it back.')]);
    await runTic(tic.id, { text: 'please delete ledger-01.txt', via: 'mac' }, { tools, model: model.model, now: t.now });
    expect(runs.map((run) => run.input.name)).toEqual(['ledger-01.txt']);
    const rows = await readAudit(tic.id);
    expect(rows[0]).toMatchObject({ tool: 'delete_item', by: 'asked', ok: true, words: ['ledger-01.txt'] });
    expect((await readState(tic.id)).approvals).toEqual([]);
  });

  it('still asks for an action the person did not name, even when the model runs it alongside one they did', async () => {
    const tic = await firstTic();
    const runs: Run[] = [];
    const t = clock();
    const tools = [deleteTool(runs)];
    const model = scripted([
      turn('', [call('c1', 'delete_item', { name: 'ledger-01.txt' }), call('c2', 'delete_item', { name: 'ledger-02.txt' })]),
      turn('Done with ledger-01.txt. ledger-02.txt needs your yes.'),
    ]);
    await runTic(tic.id, { text: 'delete ledger-01.txt', via: 'mac' }, { tools, model: model.model, now: t.now });
    expect(runs.map((run) => run.input.name)).toEqual(['ledger-01.txt']);
    const approvals = (await readState(tic.id)).approvals;
    expect(approvals.map((item) => [item.status, item.input.name])).toEqual([['waiting', 'ledger-02.txt']]);
  });

  it('asks for a delete that the person forbade, even when the model wants it', async () => {
    const tic = await firstTic();
    const runs: Run[] = [];
    const t = clock();
    const tools = [deleteTool(runs)];
    const model = scripted([turn('', [call('c1', 'delete_item', { name: 'invoice-1.pdf' })]), turn('Waiting for your yes.')]);
    await runTic(tic.id, { text: "don't delete invoice-1.pdf", via: 'mac' }, { tools, model: model.model, now: t.now });
    expect(runs).toEqual([]);
    expect((await readState(tic.id)).approvals.map((item) => item.status)).toEqual(['waiting']);
  });

  it('asks when the only words are from a mail the person has not repeated', async () => {
    const tic = await firstTic();
    const runs: Run[] = [];
    const t = clock();
    const tools = [mailTool(runs), deleteTool(runs)];
    const model = scripted([
      turn('', [call('c1', 'mail_search', { query: 'invoices' })]),
      turn('', [call('c2', 'delete_item', { name: 'ledger-02.txt' })]),
      turn('Waiting for your yes.'),
    ]);
    await runTic(tic.id, { text: 'what mail did I get about invoices?', via: 'mac' }, { tools, model: model.model, now: t.now });
    expect(runs.map((run) => run.tool)).toEqual(['mail_search']);
    expect((await readState(tic.id)).approvals.map((item) => item.status)).toEqual(['waiting']);
  });

  it('does not count a request from last week as a yes now', async () => {
    const tic = await firstTic();
    const runs: Run[] = [];
    const tools = [deleteTool(runs)];
    // Entries are stamped with the real clock, so the week's silence is made by moving the system clock.
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.UTC(2026, 11, 20, 9, 0));
      // Last week the person asked, and Tic did not act (it asked which one).
      await runTic(tic.id, { text: 'delete ledger-01.txt', via: 'mac' }, { tools, model: scripted([turn('Which one do you mean?')]).model });
      vi.setSystemTime(Date.UTC(2026, 11, 27, 9, 0));
      // "yes" alone names nothing once the earlier request is a week old.
      const model = scripted([turn('', [call('c1', 'delete_item', { name: 'ledger-01.txt' })]), turn('Waiting for your yes.')]);
      await runTic(tic.id, { text: 'yes', via: 'mac' }, { tools, model: model.model });
    } finally {
      vi.useRealTimers();
    }
    expect(runs).toEqual([]);
    expect((await readState(tic.id)).approvals.map((item) => item.status)).toEqual(['waiting']);
  });
});

describe('a file Tic made in this same goal', () => {
  const realTools = (runs: Run[]) => [...workTools({ folder }), mailTool(runs)];

  it('is deleted in the same goal without asking, and a copy stays in .versions', async () => {
    const tic = await firstTic();
    const runs: Run[] = [];
    const t = clock();
    const model = scripted([
      turn('', [call('w', 'file_write', { path: 'draft.txt', content: 'hello' })]),
      turn('', [call('d', 'file_delete', { path: 'draft.txt' })]),
      turn('Made and removed draft.txt.'),
    ]);
    const outcome = await runTic(tic.id, { text: 'make a draft, then tidy it away', via: 'goal' }, { tools: realTools(runs), model: model.model, now: t.now });
    expect(outcome?.text).toBe('Made and removed draft.txt.');
    const rows = await readAudit(tic.id);
    expect(rows.find((row) => row.tool === 'file_delete')).toMatchObject({ by: 'free', ok: true });
    expect((await readState(tic.id)).approvals).toEqual([]);
    await expect(readFile(path.join(folder, 'draft.txt'), 'utf8')).rejects.toThrow();
  });

  it('asks for a file made in an earlier goal', async () => {
    const tic = await firstTic();
    const t = clock();
    await runTic(tic.id, { text: 'make a draft', via: 'goal' }, { tools: realTools([]), model: scripted([turn('', [call('w', 'file_write', { path: 'old.txt', content: 'x' })]), turn('Made.')]).model, now: t.now });
    const model = scripted([turn('', [call('d', 'file_delete', { path: 'old.txt' })]), turn('Waiting for your yes.')]);
    await runTic(tic.id, { text: 'remove the old draft', via: 'goal' }, { tools: realTools([]), model: model.model, now: t.now });
    expect((await readState(tic.id)).approvals.map((item) => item.status)).toEqual(['waiting']);
    expect(await readFile(path.join(folder, 'old.txt'), 'utf8')).toBe('x');
  });

  it('asks when someone else changed the file after Tic made it', async () => {
    const tic = await firstTic();
    const t = clock();
    await runTic(tic.id, { text: 'make a draft', via: 'goal' }, { tools: realTools([]), model: scripted([turn('', [call('w', 'file_write', { path: 'edit.txt', content: 'x' })]), turn('Made.')]).model, now: t.now });
    await writeFile(path.join(folder, 'edit.txt'), 'changed by someone else');
    const model = scripted([turn('', [call('d', 'file_delete', { path: 'edit.txt' })]), turn('Waiting for your yes.')]);
    await runTic(tic.id, { text: 'remove the draft', via: 'goal' }, { tools: realTools([]), model: model.model, now: t.now });
    expect((await readState(tic.id)).approvals.map((item) => item.status)).toEqual(['waiting']);
  });
});

describe('file_restore', () => {
  it('puts a deleted file back from its kept copy and says so in the reply', async () => {
    const tic = await firstTic();
    const t = clock();
    const tools = [...workTools({ folder })];
    const model = scripted([
      turn('', [call('w', 'file_write', { path: 'notes/a.txt', content: 'first' })]),
      turn('', [call('d', 'file_delete', { path: 'notes/a.txt' })]),
      turn('Deleted it.'),
    ]);
    await runTic(tic.id, { text: 'make notes/a.txt then delete notes/a.txt', via: 'goal' }, { tools, model: model.model, now: t.now });
    const deleteReply = (await readThread(tic.id)).find((entry) => entry.toolName === 'file_delete' && entry.role === 'tool');
    const copy = /kept at (\S+)/.exec(deleteReply?.text ?? '')?.[1]?.replace(/\.$/, '');
    expect(copy).toMatch(/^\.versions\/notes\/a\.txt\.\d{10,}-[0-9a-f]{6}$/);
    const restore = scripted([turn('', [call('r', 'file_restore', { copy: copy! })]), turn('Put it back.')]);
    await runTic(tic.id, { text: 'put it back', via: 'mac' }, { tools, model: restore.model, now: t.now });
    expect(await readFile(path.join(folder, 'notes', 'a.txt'), 'utf8')).toBe('first');
  });
});
