// @vitest-environment node
/**
 * A public deep research the person declines: the reply offers the private run in the same reply, and the stored reply has it too.
 */
import { describe, expect, it } from 'vitest';
import { answerApproval, runTic } from '../loop';
import { firstTic, readState, readThread } from '../store';
import { call, clock, makeTool, Run, scripted, standardTools, turn, useStateDir } from './adversary-harness';

useStateDir();

describe('a declined public search', () => {
  it('the reply offers the private run on this Mac, in the same reply, and the saved reply has the offer', async () => {
    const runs: Run[] = [];
    const tic = await firstTic();
    const t = clock();
    const search = makeTool('deep_research', 'reach', runs, { preview: () => 'This sends these exact words to the web: “rent prices”' });
    const tools = standardTools(runs, [search]);
    const { model } = scripted([turn('', [call('d1', 'deep_research', { question: 'rent prices' })]), turn('Waiting for your yes.')]);
    // A public search asks first only in a private conversation (policy.ts), which is where a decline happens.
    await runTic(tic.id, { text: 'research rent prices', via: 'phone', private: true }, { tools, model, now: t.now });
    const approval = (await readState(tic.id)).approvals.filter((item) => item.status === 'waiting').at(-1)!;
    const declineModel = scripted([turn('Okay, I will not search the web.')]).model;
    const answer = await answerApproval(tic.id, approval.id, false, { via: 'phone' }, { tools, model: declineModel, now: t.now });
    expect(answer.ok).toBe(true);
    const reply = (answer as { reply: { id: string; text: string } | null }).reply!;
    expect(reply.text).toContain('Okay, I will not search the web.');
    expect(reply.text).toContain('on this Mac');
    expect(reply.text).toContain('keep it private');
    expect(runs.filter((run) => run.tool === 'deep_research')).toHaveLength(0);
    const stored = (await readThread(tic.id)).find((entry) => entry.id === reply.id)!;
    expect(stored.text).toContain('keep it private');
  });
});
