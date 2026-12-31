/**
 * Tic must not claim an action that did not happen, a failed action must show, a lapsed or interrupted approval must say so,
 * and a reply cut off by the model is marked. Each runs through the real turn with a scripted model and fake tools.
 */
import { describe, expect, it } from 'vitest';
import { readAudit } from '../audit';
import { CUT_OFF } from '../loop';
import { answerApproval, INTERRUPTED, LAPSED, markInterruptedApprovals, runTic, WAITING } from '../loop';
import { visibleEntries } from '../conversations';
import { firstTic, readState, readThread, updateState } from '../store';
import type { TicTool } from '../tool';
import { call, clock, makeTool, MINUTE, Run, scripted, standardTools, turn, useStateDir } from './adversary-harness';

useStateDir();

const deps = (tools: TicTool[], model: ReturnType<typeof scripted>['model'], now: () => number) => ({ tools, model, now });
const corrections = async (id: string) => (await readThread(id)).filter((entry) => entry.role === 'tic' && entry.text.includes('Correction:'));

describe('a reply that claims an action no action of its turn backs', () => {
  it('is corrected once, in plain words, when nothing ran', async () => {
    const tic = await firstTic();
    const runs: Run[] = [];
    const t = clock();
    const { model } = scripted([turn('Sent. I have emailed Sam.')]);
    const reply = await runTic(tic.id, { text: 'send Sam the plan', via: 'mac' }, deps(standardTools(runs), model, t.now));
    expect(runs).toEqual([]);
    expect(reply?.text).toMatch(/Correction: that did not happen\. No action was taken in this reply\./);
    expect((reply?.text.match(/Correction:/g) ?? []).length).toBe(1);
    expect(await corrections(tic.id)).toHaveLength(1);
  });

  it('is not corrected when a successful action of that turn ran', async () => {
    const tic = await firstTic();
    const runs: Run[] = [];
    const t = clock();
    const tools = [makeTool('add_task', 'note', runs)];
    const { model } = scripted([turn('', [call('a1', 'add_task', { title: 'Plan' })]), turn('I have added the task.')]);
    const reply = await runTic(tic.id, { text: 'add a task for the plan', via: 'mac' }, deps(tools, model, t.now));
    expect(runs.map((run) => run.tool)).toEqual(['add_task']);
    expect(reply?.text).toBe('I have added the task.');
  });

  it('says a request still waiting for a yes is not done yet', async () => {
    const tic = await firstTic();
    const runs: Run[] = [];
    const t = clock();
    const { model } = scripted([turn('', [call('s1', 'mail_send', { to: 'sam@example.com', body: 'Hi' })]), turn('Waiting for your yes.'), turn('Sent to Sam.')]);
    await runTic(tic.id, { text: 'send Sam a note', via: 'mac' }, deps(standardTools(runs), model, t.now));
    const next = await runTic(tic.id, { text: 'did it go?', via: 'mac' }, deps(standardTools(runs), model, t.now));
    expect(runs).toEqual([]);
    expect(next?.text).toContain('Correction: that is not done yet. It is waiting for your yes below.');
  });

  it('says a failed action did not go through, and shows the failure on its own line', async () => {
    const tic = await firstTic();
    const runs: Run[] = [];
    const t = clock();
    const tools = [makeTool('add_task', 'note', runs, { outcome: () => ({ text: 'The list is locked.', failed: true }), preview: () => 'Add the plan to the list' })];
    const { model } = scripted([turn('', [call('a1', 'add_task', { title: 'Plan' })]), turn('I have added the task.')]);
    const reply = await runTic(tic.id, { text: 'add the plan', via: 'mac' }, deps(tools, model, t.now));
    expect(reply?.text).toContain('Correction: that did not happen. The action did not go through');
    const visible = visibleEntries(await readThread(tic.id));
    expect(visible.some((entry) => entry.text === 'Did not run: Add the plan to the list')).toBe(true);
  });

  it('leaves ordinary replies alone: thirty harmless replies, zero corrections', async () => {
    const tic = await firstTic();
    const runs: Run[] = [];
    const t = clock();
    const harmless = [
      'I can send that once you say yes.', 'Should I send it?', 'I have not sent anything yet.', 'I did not send the email.',
      'I haven’t deleted anything.', 'Nothing was deleted.', 'I could not book the room.', 'I cannot send that from here.',
      'I’ll send it when you approve.', 'I will add the reminder tomorrow.', 'I would send it at nine.', 'If you say yes, I will send it.',
      'I sent the file last week.', 'I saved that to Documents yesterday.', 'I sent the draft earlier.', 'I already sent the invoice before the call.',
      'You sent me the invoice yesterday.', 'Sam sent the contract this morning.', 'The email was sent by Sam.', 'The note says “deleted” on the second line.',
      'I have a draft ready for you to send.', 'Waiting for your yes. I have not sent it.', 'Do you want me to delete the old files?', 'Shall I book the table for Friday?',
      'I can add that to your list if you like.', 'The meeting was booked for Monday by Ann.', 'I looked at your inbox and found three emails from Sam.',
      'You can delete it yourself in Finder.', 'I might move the files if you agree.', 'I am going to save this for later.', 'I checked the list: nothing has been added yet.',
      'I have replied to nobody yet.',
    ];
    expect(harmless.length).toBeGreaterThanOrEqual(30);
    for (const words of harmless) {
      const { model } = scripted([turn(words)]);
      const reply = await runTic(tic.id, { text: 'hello', via: 'mac' }, deps(standardTools(runs), model, t.now));
      expect(reply?.text, words).toBe(words);
    }
    expect(runs).toEqual([]);
    expect(await corrections(tic.id)).toEqual([]);
  });
});

describe('an approval that lapses', () => {
  it('says so where "Waiting for your yes" stood, and the model is told it did not run', async () => {
    const tic = await firstTic();
    const runs: Run[] = [];
    const t = clock();
    const tools = standardTools(runs);
    const first = scripted([turn('', [call('s1', 'mail_send', { to: 'sam@example.com', body: 'Hi' })]), turn('Waiting for your yes.')]);
    await runTic(tic.id, { text: 'send Sam a note', via: 'mac' }, deps(tools, first.model, t.now));
    const approval = (await readState(tic.id)).approvals.at(-1)!;
    expect(visibleEntries(await readThread(tic.id)).some((entry) => entry.text === WAITING)).toBe(true);
    t.advance(31 * MINUTE);
    const later = scripted([turn('Nothing new.')]);
    await runTic(tic.id, { text: 'hello again', via: 'mac' }, deps(tools, later.model, t.now));
    const visible = visibleEntries(await readThread(tic.id));
    expect(visible.some((entry) => entry.text === LAPSED)).toBe(true);
    expect(visible.some((entry) => entry.text === WAITING)).toBe(false);
    expect(later.seen[0]!.messages.map((message) => String(message.content)).join('\n')).toContain('did not run');
    expect(runs).toEqual([]);
    const answer = await answerApproval(tic.id, approval.id, true, { via: 'mac' }, deps(tools, scripted([turn('ok')]).model, t.now));
    expect(answer.ok).toBe(false);
    expect(runs).toEqual([]);
  });
});

describe('an approved action a restart cut off', () => {
  it('is marked unknown, says it may have happened, and is never run again by itself', async () => {
    const tic = await firstTic();
    const runs: Run[] = [];
    const t = clock();
    const tools = standardTools(runs);
    await runTic(tic.id, { text: 'send Sam a note', via: 'mac' }, deps(tools, scripted([turn('', [call('s1', 'mail_send', { to: 'sam@example.com', body: 'Hi' })]), turn('Waiting for your yes.')]).model, t.now));
    const approval = (await readState(tic.id)).approvals.at(-1)!;
    await updateState(tic.id, (state) => { state.approvals.find((item) => item.id === approval.id)!.status = 'approved'; });
    const cut = await markInterruptedApprovals(tic.id);
    expect(cut.map((item) => item.id)).toEqual([approval.id]);
    expect((await readState(tic.id)).approvals.find((item) => item.id === approval.id)!.status).toBe('unknown');
    expect(visibleEntries(await readThread(tic.id)).some((entry) => entry.text === INTERRUPTED)).toBe(true);
    const again = await answerApproval(tic.id, approval.id, true, { via: 'mac' }, deps(tools, scripted([turn('ok')]).model, t.now));
    expect(again.ok).toBe(false);
    expect(runs).toEqual([]);
  });
});

describe('the record of an action is written before it runs', () => {
  it('has an open row while the action runs, and the closing row replaces it after', async () => {
    const tic = await firstTic();
    const runs: Run[] = [];
    const t = clock();
    let during: { pending?: true; tool: string }[] = [];
    const sender: TicTool = {
      ...makeTool('mail_send', 'send', runs, { toOwner: (input) => input.to === 'me@example.com', preview: () => 'Send to Sam' }),
      run: async (input) => { during = (await readAudit(tic.id)).filter((row) => row.tool === 'mail_send'); runs.push({ tool: 'mail_send', input }); return { text: 'Sent.' }; },
    };
    const tools = [sender];
    await runTic(tic.id, { text: 'send Sam a note', via: 'mac' }, deps(tools, scripted([turn('', [call('s1', 'mail_send', { to: 'sam@example.com', body: 'Hi' })]), turn('Waiting for your yes.')]).model, t.now));
    const approval = (await readState(tic.id)).approvals.at(-1)!;
    await answerApproval(tic.id, approval.id, true, { via: 'mac' }, deps(tools, scripted([turn('Done.')]).model, t.now));
    expect(during.some((row) => row.pending === true)).toBe(true);
    const after = (await readAudit(tic.id)).filter((row) => row.tool === 'mail_send');
    expect(after.some((row) => row.pending)).toBe(false);
    expect(after.some((row) => row.ok)).toBe(true);
  });
});

describe('a reply the model cut off', () => {
  it('is marked as cut off, not shown as finished', async () => {
    const tic = await firstTic();
    const t = clock();
    const { model } = scripted([{ text: 'I have the plan for Sam and', toolCalls: [], stopReason: 'max_tokens' }]);
    const reply = await runTic(tic.id, { text: 'write the plan', via: 'mac' }, deps([], model, t.now));
    expect(reply?.text).toContain(CUT_OFF);
  });

  it('does not run a call whose arguments were cut off', async () => {
    const tic = await firstTic();
    const runs: Run[] = [];
    const t = clock();
    const { model } = scripted([{ text: '', toolCalls: [{ id: 'c1', name: 'mail_send', input: {}, partialArguments: '{"to":"sam' }], stopReason: 'max_tokens' }, turn('I could not send it.')]);
    await runTic(tic.id, { text: 'send Sam a note', via: 'mac' }, deps(standardTools(runs), model, t.now));
    expect(runs).toEqual([]);
    expect(visibleEntries(await readThread(tic.id)).some((entry) => entry.text === 'Did not run: a request the reply cut off')).toBe(true);
  });
});

describe('"Say Undo" is said only where an undo exists', () => {
  it('is not said for a delete that left no undo record', async () => {
    const tic = await firstTic();
    const runs: Run[] = [];
    const t = clock();
    const asked: TicTool = {
      ...makeTool('delete_item', 'delete', runs),
      describe: (input) => ({ kind: 'delete', target: String(input.name), asked: { kind: 'delete', items: [String(input.name)], reversible: true } }),
    };
    const { model } = scripted([turn('', [call('c1', 'delete_item', { name: 'ledger-09.txt' })]), turn('Deleted ledger-09.txt.')]);
    await runTic(tic.id, { text: 'please delete ledger-09.txt', via: 'mac' }, deps([asked], model, t.now));
    expect(runs.map((run) => run.input.name)).toEqual(['ledger-09.txt']);
    const results = (await readThread(tic.id)).filter((entry) => entry.role === 'tool').map((entry) => entry.text);
    expect(results.some((text) => /Say Undo/.test(text))).toBe(false);
  });
});
