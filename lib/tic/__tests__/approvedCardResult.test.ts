/** A call the person approved that shows an app view: the card goes into the chat with the result, as it does for a call that needed no yes. */
import { describe, expect, it } from 'vitest';
import { answerApproval, runTic } from '../loop';
import { firstTic, readState, readThread } from '../store';
import { call, clock, makeTool, Run, scripted, standardTools, turn, useStateDir } from './adversary-harness';

useStateDir();

const VIEW = { server: 'lab', tool: 'show_card', uri: 'ui://lab/card.html', text: 'Sales by month.', keep: { key: 'k1', htmlHash: 'h1', resultId: 'r1', run: 'run1' } };

describe('an approved call that shows an app view', () => {
  it('keeps the view on the note that records its result, so the chat shows the card', async () => {
    const tic = await firstTic();
    const t = clock();
    const runs: Run[] = [];
    const card = makeTool('show_card', 'send', runs, { preview: () => 'Show the sales card', outcome: () => ({ text: 'Sales by month.', appView: VIEW }) });
    const tools = standardTools(runs, [card]);
    const { model } = scripted([turn('', [call('c1', 'show_card', {})]), turn('Waiting for your yes.')]);
    await runTic(tic.id, { text: 'show the sales card', via: 'phone' }, { tools, model, now: t.now });
    const approval = (await readState(tic.id)).approvals.filter((item) => item.status === 'waiting').at(-1)!;
    const answer = await answerApproval(tic.id, approval.id, true, { via: 'phone' }, { tools, model: scripted([turn('Shown.')]).model, now: t.now });
    expect(answer.ok).toBe(true);
    expect(runs).toEqual([{ tool: 'show_card', input: {} }]);

    const result = (await readThread(tic.id)).find((entry) => entry.approvalId === approval.id && entry.text.includes('Result:'));
    expect(result?.appView).toEqual(VIEW);
  });

  it('adds no view to the note of an approved call that made none', async () => {
    const tic = await firstTic();
    const t = clock();
    const runs: Run[] = [];
    const plain = makeTool('plain_call', 'send', runs, { preview: () => 'Run the plain call', outcome: () => ({ text: 'Done.' }) });
    const tools = standardTools(runs, [plain]);
    const { model } = scripted([turn('', [call('p1', 'plain_call', {})]), turn('Waiting for your yes.')]);
    await runTic(tic.id, { text: 'run the plain call', via: 'phone' }, { tools, model, now: t.now });
    const approval = (await readState(tic.id)).approvals.filter((item) => item.status === 'waiting').at(-1)!;
    await answerApproval(tic.id, approval.id, true, { via: 'phone' }, { tools, model: scripted([turn('Done.')]).model, now: t.now });
    const result = (await readThread(tic.id)).find((entry) => entry.approvalId === approval.id && entry.text.includes('Result:'));
    expect(result).toBeDefined();
    expect(result?.appView).toBeUndefined();
  });
});
