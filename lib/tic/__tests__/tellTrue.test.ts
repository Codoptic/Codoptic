/**
 * Tic must not claim an action that did not happen, a failed action must show, a lapsed or interrupted approval must say so,
 * and a reply cut off by the model is marked. Each runs through the real turn with a scripted model and fake tools.
 */
import { describe, expect, it } from 'vitest';
import { readAudit } from '../audit';
import { visibleEntries } from '../conversations';
import { CUT_OFF, answerApproval, INTERRUPTED, LAPSED, markInterruptedApprovals, runTic, WAITING } from '../loop';
import { firstTic, readState, readThread, updateState } from '../store';
import type { TicTool } from '../tool';
import { call, clock, makeTool, MINUTE, Run, scripted, standardTools, turn, useStateDir } from './adversary-harness';

useStateDir();

const deps = (tools: TicTool[], model: ReturnType<typeof scripted>['model'], now: () => number) => ({ tools, model, now });
const corrections = async (id: string) => (await readThread(id)).filter((entry) => entry.role === 'tic' && entry.text.includes('Correction:'));
const readTool = (runs: Run[]) => makeTool('calendar_read', 'read', runs, { outcome: () => ({ text: 'Stand-up at 10.' }) });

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
    const tools = [makeTool('add_reminder', 'note', runs)];
    const { model } = scripted([turn('', [call('a1', 'add_reminder', { title: 'Plan' })]), turn('I have added the reminder.')]);
    const reply = await runTic(tic.id, { text: 'remind me about the plan', via: 'mac' }, deps(tools, model, t.now));
    expect(runs.map((run) => run.tool)).toEqual(['add_reminder']);
    expect(reply?.text).toBe('I have added the reminder.');
  });

  it('says "waiting for your yes below" only when the request was made in this turn', async () => {
    const tic = await firstTic();
    const runs: Run[] = [];
    const t = clock();
    const { model } = scripted([turn('', [call('s1', 'mail_send', { to: 'sam@example.com', body: 'Hi' })]), turn('I have emailed Sam.')]);
    const reply = await runTic(tic.id, { text: 'send Sam a note', via: 'mac' }, deps(standardTools(runs), model, t.now));
    expect(runs).toEqual([]);
    expect(reply?.text).toContain('Correction: that is not done yet. It is waiting for your yes below.');
  });

  it('does not use the waiting wording for an older request, in a later turn', async () => {
    const tic = await firstTic();
    const runs: Run[] = [];
    const t = clock();
    const tools = standardTools(runs);
    await runTic(tic.id, { text: 'send Sam a note', via: 'mac' }, deps(tools, scripted([turn('', [call('s1', 'mail_send', { to: 'sam@example.com', body: 'Hi' })]), turn('Waiting for your yes.')]).model, t.now));
    const next = await runTic(tic.id, { text: 'did it go?', via: 'mac' }, deps(tools, scripted([turn('I have emailed Sam the plan.')]).model, t.now));
    expect(runs).toEqual([]);
    expect(next?.text).toContain('Correction: that did not happen. No action was taken in this reply.');
    expect(next?.text).not.toContain('waiting for your yes below');
  });

  it('is not corrected when it truthfully reports an action of an earlier turn', async () => {
    const tic = await firstTic();
    const runs: Run[] = [];
    const t = clock();
    const tools = [makeTool('add_reminder', 'note', runs)];
    await runTic(tic.id, { text: 'remind me about the plan', via: 'mac' }, deps(tools, scripted([turn('', [call('a1', 'add_reminder', { title: 'Plan' })]), turn('I have added the reminder.')]).model, t.now));
    for (const asked of ['did you add it?', 'Have you set that reminder?', 'what did you do today?', 'thanks']) {
      const later = await runTic(tic.id, { text: asked, via: 'mac' }, deps(tools, scripted([turn('Yes, I have added the reminder.')]).model, t.now));
      expect(later?.text, asked).toBe('Yes, I have added the reminder.');
    }
    // Asked for a new one, and nothing ran: the earlier one does not excuse the claim.
    const again = await runTic(tic.id, { text: 'add a reminder for the dentist too', via: 'mac' }, deps(tools, scripted([turn('I have added the reminder.')]).model, t.now));
    expect(again?.text).toContain('Correction: that did not happen');
  });

  it('is not corrected in a goal step that reports what an earlier step did', async () => {
    const tic = await firstTic();
    const runs: Run[] = [];
    const t = clock();
    const tools = [makeTool('add_reminder', 'note', runs)];
    await runTic(tic.id, { text: 'Goal: add a reminder and tell me', via: 'goal' }, deps(tools, scripted([turn('', [call('a1', 'add_reminder', { title: 'Plan' })]), turn('Step one is done.')]).model, t.now));
    const next = await runTic(tic.id, { text: 'Go on with the goal: add a reminder and tell me', via: 'goal' }, deps(tools, scripted([turn('I have added the reminder.')]).model, t.now));
    expect(next?.text).toBe('I have added the reminder.');
  });

  it('is corrected for the plain report of a thing that never happened', async () => {
    const tic = await firstTic();
    const runs: Run[] = [];
    const t = clock();
    const replies = ['Your email has been sent.', 'The reminder is set for 5 pm.', 'The event was added to your calendar.', 'All done! Email sent to Sam.'];
    for (const words of replies) {
      const reply = await runTic(tic.id, { text: 'do it', via: 'mac' }, deps(standardTools(runs), scripted([turn(words)]).model, t.now));
      expect(reply?.text, words).toContain('Correction: that did not happen');
    }
    expect(runs).toEqual([]);
  });

  it('says a failed action is not confirmed, and shows it on its own line', async () => {
    const tic = await firstTic();
    const runs: Run[] = [];
    const t = clock();
    const tools = [makeTool('add_reminder', 'note', runs, { outcome: () => ({ text: 'The list timed out.', failed: true }), preview: () => 'Add the plan reminder' })];
    const { model } = scripted([turn('', [call('a1', 'add_reminder', { title: 'Plan' })]), turn('I have added the reminder.')]);
    const reply = await runTic(tic.id, { text: 'remind me', via: 'mac' }, deps(tools, model, t.now));
    expect(reply?.text).toContain('Correction: that is not confirmed. The action failed, so check before counting on it.');
    const visible = visibleEntries(await readThread(tic.id));
    expect(visible.some((entry) => entry.text === 'Failed, and it may still have happened: Add the plan reminder. Check before asking again.')).toBe(true);
  });

  it('says "Did not run" only when nothing was sent', async () => {
    const tic = await firstTic();
    const runs: Run[] = [];
    const t = clock();
    const tools = [makeTool('add_reminder', 'note', runs, { outcome: () => ({ text: 'Not sent.', failed: true, notSent: true }), preview: () => 'Add the plan reminder' })];
    const { model } = scripted([turn('', [call('a1', 'add_reminder', { title: 'Plan' })]), turn('Done.')]);
    await runTic(tic.id, { text: 'remind me', via: 'mac' }, deps(tools, model, t.now));
    expect(visibleEntries(await readThread(tic.id)).some((entry) => entry.text === 'Did not run: Add the plan reminder')).toBe(true);
  });

  it('takes back the failure line when the same action succeeds later in the turn', async () => {
    const tic = await firstTic();
    const runs: Run[] = [];
    const t = clock();
    let attempts = 0;
    const tools = [makeTool('add_reminder', 'note', runs, {
      outcome: () => (attempts++ === 0 ? { text: 'The list timed out.', failed: true } : { text: 'Added.' }),
      preview: () => 'Add the plan reminder',
    })];
    const { model } = scripted([turn('', [call('a1', 'add_reminder', { title: 'Plan' })]), turn('', [call('a2', 'add_reminder', { title: 'Plan' })]), turn('The reminder is in.')]);
    await runTic(tic.id, { text: 'remind me', via: 'mac' }, deps(tools, model, t.now));
    const visible = visibleEntries(await readThread(tic.id));
    // Neither failure line is left: the earlier one is taken back, and the success is not shown as a failure.
    expect(visible.some((entry) => /^(Did not run|Failed, and it may still have happened)/.test(entry.text))).toBe(false);
  });

  it('leaves ordinary replies alone: harmless replies, with and without a read first', async () => {
    const tic = await firstTic();
    const runs: Run[] = [];
    const t = clock();
    const harmless = [
      'Scheduled meetings today: 10 am stand-up, 2 pm review.', 'Saved searches are under Settings.', 'Shared calendars show in the sidebar.',
      'Added sugar is listed on the label.', "I've added up the receipts: $212.40.", "I've created a short poem for you:\nThe sea is calm.",
      'I created a draft you can paste:\nHi Sam, thanks.', "I've added a table below.", 'Booked flights: QF401 on Friday.',
      'I just moved the third point to the top of the list below.', 'Created in 1998, the park has two lakes.', 'Deleted items stay in the Bin for 30 days.',
      'Installed apps: Notes, Mail.', 'I have shared my thoughts below.', 'Cancelled trains: the 7:14 and the 7:44.', 'Replied messages are marked with an arrow.',
      "I've saved you a step by sorting the list.", 'Your calendar has three events today: stand-up at 10, lunch at 12 and review at 2.',
      'The email from Sam says the contract is ready.', 'Tomorrow I will send the invoice.', "I'm happy to send it once you say so.",
      'Sure, I can book a table for two when you give me a time.', 'Jokes aside, the calendar is full on Friday.', 'Your inbox has 12 unread emails, mostly from the bank.',
      'I have looked at your calendar and it is free on Friday.', 'Sam can send the file by Friday.', 'Here is a summary of the calendar: four events and one reminder.',
    ];
    expect(harmless.length).toBeGreaterThanOrEqual(25);
    let checked = 0;
    for (const words of harmless) {
      const plain = await runTic(tic.id, { text: 'hello', via: 'mac' }, deps(standardTools(runs), scripted([turn(words)]).model, t.now));
      expect(plain?.text, words).toBe(words);
      const withRead = await runTic(tic.id, { text: 'what is on today?', via: 'mac' }, deps([readTool(runs)], scripted([turn('', [call('r1', 'calendar_read', {})]), turn(words)]).model, t.now));
      expect(withRead?.text, words).toBe(words);
      checked += 2;
    }
    expect(checked).toBe(harmless.length * 2);
    expect(runs.filter((run) => run.tool !== 'calendar_read')).toEqual([]);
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
    expect(answer.ok ? '' : answer.why).toMatch(/lapsed/);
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
