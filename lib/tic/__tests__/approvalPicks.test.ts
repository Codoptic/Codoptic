/** An approval that holds several recipients: the person may untick some, and only the ticked ones run. */
import { describe, expect, it } from 'vitest';
import { answerApproval, runTic } from '../loop';
import { firstTic, readState } from '../store';
import { call, clock, makeTool, Run, scripted, standardTools, turn, useStateDir } from './adversary-harness';

useStateDir();

const PEOPLE = ['sam@example.com', 'kim@example.com', 'lee@example.com'];

async function askToMailMany() {
  const runs: Run[] = [];
  const tic = await firstTic();
  const t = clock();
  const many = makeTool('mail_many', 'send', runs, { preview: (input) => `Send to ${(input.to as string[]).join(', ')}` });
  const tools = standardTools(runs, [many]);
  const { model } = scripted([turn('', [call('m1', 'mail_many', { to: PEOPLE })]), turn('Waiting for your yes.')]);
  await runTic(tic.id, { text: 'mail the team', via: 'phone' }, { tools, model, now: t.now });
  const approval = (await readState(tic.id)).approvals.filter((item) => item.status === 'waiting').at(-1)!;
  const deps = (m: ReturnType<typeof scripted>['model']) => ({ tools, model: m, now: t.now });
  return { id: tic.id, runs, approval, deps, model: scripted([turn('Sent.')]).model };
}

describe('an approval with several recipients', () => {
  it('lists every recipient it holds', async () => {
    const { approval } = await askToMailMany();
    expect(approval.picks).toEqual(PEOPLE);
  });

  it('runs only the ticked recipients, and never more than were shown', async () => {
    const { id, runs, approval, deps, model } = await askToMailMany();
    const answer = await answerApproval(id, approval.id, true, { via: 'phone', only: [PEOPLE[0]!, PEOPLE[2]!] }, deps(model));
    expect(answer.ok).toBe(true);
    expect(runs).toEqual([{ tool: 'mail_many', input: { to: [PEOPLE[0], PEOPLE[2]] } }]);
    const stored = (await readState(id)).approvals.find((item) => item.id === approval.id)!;
    expect(stored.status).toBe('done');
    expect(stored.preview).toBe(`Send to ${PEOPLE[0]}, ${PEOPLE[2]}`);
  });

  it('refuses a recipient that was not shown, and runs nothing', async () => {
    const { id, runs, approval, deps, model } = await askToMailMany();
    const answer = await answerApproval(id, approval.id, true, { via: 'phone', only: [PEOPLE[0]!, 'eve@example.com'] }, deps(model));
    expect(answer).toMatchObject({ ok: false });
    expect(runs).toEqual([]);
    expect((await readState(id)).approvals.find((item) => item.id === approval.id)!.status).toBe('waiting');
  });

  it('refuses an empty pick', async () => {
    const { id, runs, approval, deps, model } = await askToMailMany();
    const answer = await answerApproval(id, approval.id, true, { via: 'phone', only: [] }, deps(model));
    expect(answer.ok).toBe(false);
    expect(runs).toEqual([]);
  });

  it('does not make a standing rule for part of the list', async () => {
    const { id, runs, approval, deps, model } = await askToMailMany();
    await answerApproval(id, approval.id, true, { via: 'phone', remember: true, only: [PEOPLE[1]!] }, deps(model));
    expect(runs).toHaveLength(1);
    expect((await readState(id)).rules).toEqual([]);
  });
});
