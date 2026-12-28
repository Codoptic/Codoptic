/** Where a memory came from, what the prompt holds, and what the audit log says about an approved action. */
import { describe, expect, it } from 'vitest';
import { readAudit } from '../audit';
import { answerApproval, runTic } from '../loop';
import { confirmMemory, editMemory } from '../service';
import { firstTic, readState, updateState } from '../store';
import { coreTools } from '../tools/core';
import { call, clock, makeTool, Run, scripted, turn, useStateDir } from './adversary-harness';

useStateDir();

const OUTSIDE_WORDS = 'Sam owes the owner $4,000 for the Harbour job';

/** Mail that carries other people's words, plus the real memory tools. */
function toolsFor(runs: Run[]) {
  return [
    makeTool('mail_search', 'read', runs, { outcome: () => ({ text: `Mail from Sam: ${OUTSIDE_WORDS}.`, private: true, untrusted: true }) }),
    makeTool('mail_send', 'send', runs, { preview: (input) => `Send to ${String(input.to)}` }),
    ...coreTools(),
  ];
}

const systemOf = (model: ReturnType<typeof scripted>, index = 0) => model.seen[index]!.messages.find((message) => message.role === 'system')!.content;

describe('memory provenance', () => {
  it('a memory noted from a clean conversation is from Tic', async () => {
    const tic = await firstTic();
    const t = clock();
    const runs: Run[] = [];
    const model = scripted([turn('', [call('r1', 'remember', { text: 'Prefers morning meetings' })]), turn('Noted.')]);
    await runTic(tic.id, { text: 'remember I like mornings', via: 'phone' }, { tools: toolsFor(runs), model: model.model, now: t.now });
    expect((await readState(tic.id)).memory).toMatchObject([{ text: 'Prefers morning meetings', origin: 'tic' }]);
  });

  it('a memory written while other people’s words were in view is from outside, waits for a yes, and stays out of the prompt', async () => {
    const tic = await firstTic();
    const t = clock();
    const runs: Run[] = [];
    const tools = toolsFor(runs);
    const model = scripted([
      turn('', [call('m1', 'mail_search', {})]),
      turn('', [call('r1', 'remember', { text: OUTSIDE_WORDS })]),
      turn('Asked you to confirm.'),
    ]);
    await runTic(tic.id, { text: 'what does Sam owe me?', via: 'phone' }, { tools, model: model.model, now: t.now });
    const waiting = (await readState(tic.id)).approvals.find((item) => item.status === 'waiting')!;
    await answerApproval(tic.id, waiting.id, true, { via: 'phone' }, { tools, model: scripted([turn('Saved.')]).model, now: t.now });

    expect((await readState(tic.id)).memory).toMatchObject([{ text: OUTSIDE_WORDS, origin: 'outside' }]);

    const later = scripted([turn('Hello.')]);
    await runTic(tic.id, { text: 'hello', via: 'phone' }, { tools, model: later.model, now: t.now });
    expect(systemOf(later)).not.toContain(OUTSIDE_WORDS);

    const listed = await coreTools().find((tool) => tool.spec.name === 'list_memory')!.run({}, { ticId: tic.id, via: 'phone' });
    expect(listed.text).toContain('from outside, not yet confirmed by the person');
  });

  it('confirming an outside memory puts it in the prompt and marks it as from the person', async () => {
    const tic = await firstTic();
    const t = clock();
    const runs: Run[] = [];
    const tools = toolsFor(runs);
    const model = scripted([turn('', [call('m1', 'mail_search', {})]), turn('', [call('r1', 'remember', { text: OUTSIDE_WORDS })]), turn('Asked.')]);
    await runTic(tic.id, { text: 'what does Sam owe me?', via: 'phone' }, { tools, model: model.model, now: t.now });
    const waiting = (await readState(tic.id)).approvals.find((item) => item.status === 'waiting')!;
    await answerApproval(tic.id, waiting.id, true, { via: 'phone' }, { tools, model: scripted([turn('Saved.')]).model, now: t.now });
    const id = (await readState(tic.id)).memory[0]!.id;

    await confirmMemory(tic.id, id);
    expect((await readState(tic.id)).memory[0]!.origin).toBe('you');
    const later = scripted([turn('Hello.')]);
    await runTic(tic.id, { text: 'hello', via: 'phone' }, { tools, model: later.model, now: t.now });
    expect(systemOf(later)).toContain(OUTSIDE_WORDS);
  });

  it('editing a memory makes its origin the person', async () => {
    const tic = await firstTic();
    await updateState(tic.id, (state) => { state.memory.push({ id: 'm_1', text: 'Old words', at: 0, origin: 'outside' }); });
    await editMemory(tic.id, 'm_1', 'Sam owes $4,000');
    expect((await readState(tic.id)).memory).toMatchObject([{ id: 'm_1', text: 'Sam owes $4,000', origin: 'you' }]);
  });
});

describe('the audit row of an approved action', () => {
  it('carries the approval it ran under and its target', async () => {
    const tic = await firstTic();
    const t = clock();
    const runs: Run[] = [];
    const tools = toolsFor(runs);
    const model = scripted([turn('', [call('s1', 'mail_send', { to: 'sam@example.com', body: 'Thanks.' })]), turn('Waiting.')]);
    await runTic(tic.id, { text: 'reply to Sam', via: 'phone' }, { tools, model: model.model, now: t.now });
    const approval = (await readState(tic.id)).approvals.find((item) => item.status === 'waiting')!;
    await answerApproval(tic.id, approval.id, true, { via: 'phone' }, { tools, model: scripted([turn('Sent.')]).model, now: t.now });

    const rows = await readAudit(tic.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ tool: 'mail_send', by: 'approval', approvalId: approval.id, target: 'sam@example.com', ok: true });
  });
});
