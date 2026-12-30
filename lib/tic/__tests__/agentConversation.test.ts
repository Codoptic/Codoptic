/**
 * One real conversation through the chat loop with a fake model: "make me an agent that ..." through the person's yes to
 * the agreement, to the agent's first scheduled run, which sends once under the agreement and is counted.
 */
import { describe, expect, it } from 'vitest';
import { answerApproval, runTic } from '../loop';
import { loadGrants } from '../agents/grants';
import { dayKeyOf } from '../agents/grantRun';
import { inOccurrence } from '../agents/occurrence';
import { firstTic, readState } from '../store';
import { agentTools } from '../tools/agents';
import { call, clock, Run, scripted, standardTools, turn, useStateDir } from './adversary-harness';

useStateDir();

const DRAFT = {
  name: 'Weekly numbers',
  purpose: 'Sends the weekly numbers to Sam and Ali.',
  instructions: 'Gather the weekly numbers and email them to Sam and Ali.',
  tools: ['mail_send'],
  starts: ['weekly fri 17:30'],
  sends_to: ['sam@example.com', 'ali@example.com'],
  sends_per_day: 1,
  examples: [{ input: 'Week 12 numbers ready', expected: 'Numbers sent to Sam and Ali' }],
  questions: [],
};

/** The fake model behind the agent tools: a draft when asked to draft, otherwise nothing it is not asked for. */
const fakeAsk = async (prompt: string) => {
  if (prompt.includes('Draft an agent')) return JSON.stringify(DRAFT);
  if (prompt.includes('Does the result meet')) return '{"passed": true, "why": "Numbers went to Sam and Ali."}';
  return 'Numbers sent to Sam and Ali.';
};

describe('a conversation from making an agent to its first scheduled run', () => {
  it('makes it paused, agrees it with one yes, and the first scheduled run sends once and is counted', async () => {
    const id = (await firstTic()).id;
    const t = clock();
    const runs: Run[] = [];
    const tools = [...agentTools({ ask: fakeAsk, connected: () => ['mail_send'] }), ...standardTools(runs)];
    const deps = (model: ReturnType<typeof scripted>['model']) => ({ tools, model, now: t.now });

    // 1. "make me an agent that sends the weekly numbers to these two people"
    const make = scripted([turn('', [call('m1', 'make_agent', { sentence: 'make me an agent that sends the weekly numbers to these two people' })]), turn('Made it. It is paused until you agree.')]);
    await runTic(id, { text: 'make me an agent that sends the weekly numbers to these two people', via: 'phone' }, deps(make.model));
    let waiting = (await readState(id)).approvals.filter((item) => item.status === 'waiting');
    if (waiting.length) await answerApproval(id, waiting.at(-1)!.id, true, { via: 'phone' }, deps(scripted([turn('Made it.')]).model));
    // make_agent puts the agent on its own Tic, so that Tic is the one whose runs and grants are checked.
    const agentId = (await (await import('../store')).listTics()).find((item) => item.agent?.sendsTo.length)!.id;
    let tic = (await (await import('../store')).listTics()).find((item) => item.id === agentId)!;
    expect(tic.agent?.paused).toBe(true);
    expect(tic.agent?.sendsTo).toEqual(['sam@example.com', 'ali@example.com']);
    expect(runs).toEqual([]);

    // 2. "agree the sends" — one card, one yes
    const agree = scripted([turn('', [call('a1', 'agree_agent', { name: 'Weekly numbers', people: ['sam@example.com', 'ali@example.com'], daily: 1, days: 30 })]), turn('Agreed. It will start on its schedule.')]);
    await runTic(id, { text: 'agree the sends to Sam and Ali', via: 'phone' }, deps(agree.model));
    waiting = (await readState(id)).approvals.filter((item) => item.status === 'waiting');
    expect(waiting.length).toBe(1);
    await answerApproval(id, waiting[0]!.id, true, { via: 'phone' }, deps(scripted([turn('Agreed.')]).model));
    tic = (await (await import('../store')).listTics()).find((item) => item.id === agentId)!;
    expect(tic.agent?.paused).toBe(false);
    expect((await loadGrants(agentId)).length).toBe(1);
    expect(runs).toEqual([]);

    // 3. The first scheduled run: a routine's words, the agent sends to Sam under the agreement.
    const scheduled = scripted([turn('', [call('s1', 'mail_send', { to: ['sam@example.com'], subject: 'Week 12 numbers', body: 'Numbers attached.' })]), turn('Sent to Sam.')]);
    // The scheduler runs each slot as an occurrence; this is that slot.
    const first = await inOccurrence(Date.now(), () => runTic(agentId, { text: 'Gather the weekly numbers and email them to Sam and Ali.', via: 'routine' }, deps(scheduled.model)), tic.agent!.routineIds![0]!);
    expect(runs).toEqual([{ tool: 'mail_send', input: { to: ['sam@example.com'], subject: 'Week 12 numbers', body: 'Numbers attached.' } }]);
    expect(first).toBeTruthy();
    const grant = (await loadGrants(agentId))[0]!;
    expect(grant.days[dayKeyOf(Date.now())] ?? grant.days[dayKeyOf(t.now())]).toBe(1);
  });
});
