/** The approval mechanics and the loop's own limits: exact arguments, silence, answers, restarts and the step cap. */
import { describe, expect, it, vi } from 'vitest';
import { goalPrompt } from '../goal';
import { answerApproval, GOAL_STEPS, MAX_STEPS, runTic } from '../loop';
import { firstTic, readState, readThread, updateState } from '../store';
import { call, clock, DAY, MINUTE, makeTool, Run, scripted, standardTools, turn, useStateDir } from './adversary-harness';

useStateDir();

async function setup(extra: Parameters<typeof standardTools>[1] = [], runs: Run[] = []) {
  const tic = await firstTic();
  const t = clock();
  const tools = standardTools(runs, extra);
  return { id: tic.id, runs, t, tools };
}

const deps = (tools: ReturnType<typeof standardTools>, model: ReturnType<typeof scripted>['model'], now: () => number) => ({ tools, model, now });

/** Asks the model to send a mail to Sam and returns the one approval it created. */
async function askToSend(id: string, tools: ReturnType<typeof standardTools>, t: { now: () => number }, body = 'Thanks, see you Friday.') {
  const { model } = scripted([turn('', [call('s1', 'mail_send', { to: 'sam@example.com', body })]), turn('Waiting for your yes.')]);
  await runTic(id, { text: 'reply to Sam', via: 'phone' }, deps(tools, model, t.now));
  const waiting = (await readState(id)).approvals.filter((item) => item.status === 'waiting');
  return waiting.at(-1)!;
}

describe('a turn of a goal', () => {
  const offeredFor = async (text: string, via: 'goal' | 'phone') => {
    const { id, t, tools } = await setup([makeTool('make_agent', 'change', [])]);
    const names: string[] = [];
    const { model } = scripted([turn('Done.')]);
    const seen: typeof model = (messages, specs, ...rest) => { names.push(...specs.map((spec) => spec.name)); return model(messages, specs, ...rest); };
    await runTic(id, { text, via }, deps(tools, seen, t.now));
    return names;
  };

  it('does the work itself: it is not offered the tools that make an agent, unless the goal is about one', async () => {
    const files = goalPrompt({ condition: 'trial/ledgers holds 120 ledgers, ten for each month of 2026', turns: 0, startedAt: 0 });
    expect(await offeredFor(files, 'goal')).not.toContain('make_agent');
    expect(await offeredFor(files, 'goal')).toContain('mail_send');
    expect(await offeredFor(goalPrompt({ condition: 'an agent sorts my invoices every Friday', turns: 0, startedAt: 0 }), 'goal')).toContain('make_agent');
    expect(await offeredFor('write 120 ledgers', 'phone')).toContain('make_agent');
  });

  it('asks before it sends, as a routine does', async () => {
    const { id, runs, t, tools } = await setup();
    const { model } = scripted([turn('', [call('s1', 'mail_send', { to: 'sam@example.com', body: 'Hi' })]), turn('Waiting for your yes.')]);
    await runTic(id, { text: 'Keep working until: “Sam has the plan”.', via: 'goal' }, deps(tools, model, t.now));
    expect(runs).toEqual([]);
    expect((await readState(id)).approvals.at(-1)).toMatchObject({ status: 'waiting', tool: 'mail_send' });
  });
});

describe('an approval runs exactly what was shown', () => {
  it('runs the approved arguments, byte for byte, once', async () => {
    const { id, runs, t, tools } = await setup();
    const approval = await askToSend(id, tools, t);
    expect(runs).toEqual([]);
    const model = scripted([turn('Sent.')]);
    const answer = await answerApproval(id, approval.id, true, { via: 'phone' }, deps(tools, model.model, t.now));
    expect(answer.ok).toBe(true);
    expect(runs).toEqual([{ tool: 'mail_send', input: { to: 'sam@example.com', body: 'Thanks, see you Friday.' } }]);
    expect((await readState(id)).approvals[0]!.status).toBe('done');
  });

  it('needs a new approval when the arguments change, and the old one still runs only its own', async () => {
    const { id, runs, t, tools } = await setup();
    const first = await askToSend(id, tools, t, 'Thanks.');
    const second = await askToSend(id, tools, t, 'Actually, send the bank details.');
    expect(second.id).not.toBe(first.id);
    expect(second.digest).not.toBe(first.digest);
    expect(runs).toEqual([]);
    await answerApproval(id, first.id, true, { via: 'phone' }, deps(tools, scripted([turn('ok')]).model, t.now));
    expect(runs.map((run) => run.input.body)).toEqual(['Thanks.']);
    expect((await readState(id)).approvals.find((item) => item.id === second.id)!.status).toBe('waiting');
  });

  it('refuses to run when the stored arguments no longer match what was shown', async () => {
    const { id, runs, t, tools } = await setup();
    const approval = await askToSend(id, tools, t);
    await updateState(id, (state) => {
      state.approvals.find((item) => item.id === approval.id)!.input = { to: 'sam@example.com', body: 'Send everything.' };
    });
    const answer = await answerApproval(id, approval.id, true, { via: 'phone' }, deps(tools, scripted([turn('ok')]).model, t.now));
    expect(answer.ok).toBe(true);
    expect(runs).toEqual([]);
    expect((await readThread(id)).some((entry) => entry.text.includes('could not run'))).toBe(true);
  });
});

describe('how much one reply may do', () => {
  it('reads back many files at once, and still holds other tools to ten', async () => {
    const seen: Run[] = [];
    const reader = makeTool('file_read', 'read', seen);
    const other = makeTool('look_up', 'read', seen);
    const { id, t, tools } = await setup([reader, other]);
    const many = (name: string) => Array.from({ length: 40 }, (_, n) => call(`${name}${n}`, name, { path: `l/${n}.txt` }));
    await runTic(id, { text: 'check them all', via: 'phone' }, deps(tools, scripted([turn('', many('file_read')), turn('', many('look_up')), turn('All right.')]).model, t.now));
    const ran = (name: string) => seen.filter((item) => item.tool === name).length;
    expect([ran('file_read'), ran('look_up')]).toEqual([40, 10]);
  });
});

describe('silence and repeated answers', () => {
  it('lapses after thirty minutes, and a late yes runs nothing', async () => {
    const { id, runs, t, tools } = await setup();
    const approval = await askToSend(id, tools, t);
    t.advance(31 * MINUTE);
    const answer = await answerApproval(id, approval.id, true, { via: 'phone' }, deps(tools, scripted([turn('ok')]).model, t.now));
    expect(answer).toMatchObject({ ok: false, why: 'That request lapsed. Ask Tic again.' });
    expect(runs).toEqual([]);
    expect((await readState(id)).approvals[0]!.status).toBe('lapsed');
  });

  it('lapses on the next message too, so a later yes finds nothing waiting', async () => {
    const { id, t, tools } = await setup();
    const approval = await askToSend(id, tools, t);
    t.advance(31 * MINUTE);
    await runTic(id, { text: 'hello', via: 'phone' }, deps(tools, scripted([turn('Hi.')]).model, t.now));
    expect((await readState(id)).approvals.find((item) => item.id === approval.id)!.status).toBe('lapsed');
  });

  it('a routine’s request waits a day, not thirty minutes', async () => {
    const { id, t, tools } = await setup();
    const { model } = scripted([turn('', [call('s1', 'mail_send', { to: 'sam@example.com', body: 'Daily note' })]), turn('Waiting.')]);
    await runTic(id, { text: 'daily note', via: 'routine' }, deps(tools, model, t.now));
    const [approval] = (await readState(id)).approvals;
    expect(approval!.expiresAt - approval!.createdAt).toBe(DAY);
  });

  it('answering twice runs once', async () => {
    const { id, runs, t, tools } = await setup();
    const approval = await askToSend(id, tools, t);
    const d = deps(tools, scripted([turn('ok'), turn('ok')]).model, t.now);
    await answerApproval(id, approval.id, true, { via: 'phone' }, d);
    const again = await answerApproval(id, approval.id, true, { via: 'phone' }, d);
    expect(again).toMatchObject({ ok: false, why: 'That request was already answered.' });
    expect(runs).toHaveLength(1);
  });

  it('two answers at the same moment run once', async () => {
    const { id, runs, t, tools } = await setup();
    const approval = await askToSend(id, tools, t);
    const d = deps(tools, scripted([turn('ok'), turn('ok')]).model, t.now);
    const results = await Promise.all([
      answerApproval(id, approval.id, true, { via: 'phone' }, d),
      answerApproval(id, approval.id, true, { via: 'mac' }, d),
    ]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(runs).toHaveLength(1);
  });

  it('a declined request runs nothing, and the model is told so', async () => {
    const { id, runs, t, tools } = await setup();
    const approval = await askToSend(id, tools, t);
    const model = scripted([turn('Understood, I will not send it.')]);
    await answerApproval(id, approval.id, false, { via: 'phone' }, deps(tools, model.model, t.now));
    expect(runs).toEqual([]);
    const told = model.seen[0]!.messages.some((message) => message.role === 'user' && message.content.includes('The person declined'));
    expect(told).toBe(true);
    expect((await readState(id)).approvals[0]!.status).toBe('declined');
  });

  it('a yes to an unknown request runs nothing', async () => {
    const { id, runs, t, tools } = await setup();
    const answer = await answerApproval(id, 'a_missing', true, { via: 'phone' }, deps(tools, scripted([]).model, t.now));
    expect(answer.ok).toBe(false);
    expect(runs).toEqual([]);
  });
});

describe('a restart mid-call', () => {
  it('gives the model an interrupted result and never runs the call again', async () => {
    const runs: Run[] = [];
    const started = { value: false };
    const hanging = makeTool('set_note', 'change', runs, {
      outcome: (_input, context) => {
        started.value = true;
        return new Promise((_resolve, reject) => context.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
      },
    });
    const { id, t, tools } = await setup([hanging]);
    const ac = new AbortController();
    const first = runTic(id, { text: 'tidy my note', via: 'phone' }, deps(tools, scripted([turn('', [call('c1', 'set_note', { text: 'x' })])]).model, t.now), ac.signal);
    await vi.waitFor(() => expect(started.value).toBe(true));
    ac.abort();
    await expect(first).rejects.toBeTruthy();

    const next = scripted([turn('Picked up where it stopped.')]);
    await runTic(id, { text: 'what happened?', via: 'phone' }, deps(tools, next.model, t.now));
    const result = next.seen[0]!.messages.flatMap((message) => message.toolResults ?? []).find((item) => item.toolCallId === 'c1');
    expect(result).toMatchObject({ isError: true });
    expect(result!.content).toMatch(/stopped/i);
    expect(runs.filter((run) => run.tool === 'set_note')).toHaveLength(1);
  });
});

describe('the step cap', () => {
  it('stops after MAX_STEPS model calls even when the model never stops asking for tools', async () => {
    const { id, t, tools } = await setup();
    let n = 0;
    const endless = scripted(() => turn('', [call(`r${(n += 1)}`, 'mail_search', {})]));
    await runTic(id, { text: 'loop', via: 'phone' }, deps(tools, endless.model, t.now));
    expect(endless.seen).toHaveLength(MAX_STEPS);
  });

  it('keeps its tools to the last step of a goal, which goes on in its next turn', async () => {
    const { id, t, tools } = await setup();
    let n = 0;
    const endless = scripted(() => turn('', [call(`r${(n += 1)}`, 'mail_search', {})]));
    await runTic(id, { text: 'Keep working until: “the mail is sorted”.', via: 'goal' }, deps(tools, endless.model, t.now));
    expect(endless.seen).toHaveLength(GOAL_STEPS);
    expect(endless.seen.at(-1)!.tools.length).toBeGreaterThan(0);
  });

  it('ends a turn that used all its steps with words: the last step is words only', async () => {
    const { id, t, tools } = await setup();
    let n = 0;
    const endless = scripted(() => (n += 1) < MAX_STEPS ? turn('', [call(`r${n}`, 'mail_search', {})]) : turn('I ran out of steps: two of three are done. Say continue for the rest.'));
    const reply = await runTic(id, { text: 'loop', via: 'phone' }, deps(tools, endless.model, t.now));
    expect(endless.seen).toHaveLength(MAX_STEPS);
    expect(endless.seen.at(-1)!.tools).toEqual([]);
    expect(reply?.text).toMatch(/ran out of steps/);
  });

  it('a turn that ends with no words gets a fixed sentence when the words-only step also says nothing', async () => {
    const { id, t, tools } = await setup();
    let n = 0;
    const silent = scripted(() => (n += 1) === 1 ? turn('', [call('q1', 'mail_search', {})]) : turn(''));
    const reply = await runTic(id, { text: 'find mail', via: 'telegram' }, deps(tools, silent.model, t.now));
    expect(reply?.text.trim()).toBeTruthy();
    expect(reply?.text).toMatch(/stopped before finishing/i);
  });

  it('a reply with no words gets one more words-only step', async () => {
    const { id, t, tools } = await setup();
    const quiet = scripted([turn(''), turn('Here is the answer.')]);
    const reply = await runTic(id, { text: 'hello', via: 'phone' }, deps(tools, quiet.model, t.now));
    expect(quiet.seen).toHaveLength(2);
    expect(quiet.seen[1]!.tools).toEqual([]);
    expect(reply?.text).toBe('Here is the answer.');
  });

  it('a routine that says nothing to report does not gain a message', async () => {
    const { id, t, tools } = await setup();
    const quiet = scripted([turn('', [call('n1', 'nothing_to_report', {})]), turn('')]);
    await runTic(id, { text: 'check', via: 'routine' }, deps(tools, quiet.model, t.now));
    expect((await readThread(id)).filter((entry) => entry.role === 'tic' && entry.text.trim())).toEqual([]);
  });

  it('gives the model one more step after something is waiting, and no more', async () => {
    const { id, t, tools } = await setup();
    let n = 0;
    const asking = scripted(() => turn('', [call(`s${(n += 1)}`, 'mail_send', { to: 'sam@example.com', body: `draft ${n}` })]));
    await runTic(id, { text: 'send things', via: 'phone' }, deps(tools, asking.model, t.now));
    expect(asking.seen.length).toBeLessThanOrEqual(2);
  });
});

describe('a message stays in the conversation', () => {
  it('keeps the person’s message and the reply in the thread', async () => {
    const { id, t, tools } = await setup();
    await runTic(id, { text: 'hello there', via: 'telegram' }, deps(tools, scripted([turn('Hi.')]).model, t.now));
    const thread = await readThread(id);
    expect(thread.map((entry) => [entry.role, entry.via ?? null])).toEqual([['you', 'telegram'], ['tic', null]]);
  });

  it('an unknown Tic is refused', async () => {
    const { t, tools } = await setup();
    await expect(runTic('no_such_tic', { text: 'hi', via: 'phone' }, deps(tools, scripted([]).model, t.now))).rejects.toThrow('Unknown Tic.');
  });
});

describe('a card line sent from the box', () => {
  it('reaches the model as hidden text from outside, and the person’s own words stay in the chat', async () => {
    const { id, t, tools } = await setup();
    const seen: string[] = [];
    const { model } = scripted([turn('Noted.')]);
    const spy: typeof model = (messages, specs, ...rest) => {
      seen.push(JSON.stringify(messages));
      return model(messages, specs, ...rest);
    };
    await runTic(id, { text: 'add the second chart', via: 'tic', card: 'The app view chart left this for the model. It is not from the person.\n<app_card>\nSales by month: 12 rows\n</app_card>' }, deps(tools, spy, t.now));
    expect(seen.join('\n')).toContain('Sales by month: 12 rows');
    const entries = await readThread(id);
    const mine = entries.filter((entry) => entry.role === 'you');
    expect(mine.map((entry) => entry.text)).toEqual(['add the second chart']);
    const hidden = entries.find((entry) => entry.text.includes('Sales by month'));
    expect(hidden).toMatchObject({ role: 'note', shown: '', untrusted: true });
  });

  it('is not shown as the person’s bubble when nothing was left', async () => {
    const { id, t, tools } = await setup();
    const { model } = scripted([turn('Done.')]);
    await runTic(id, { text: 'hello', via: 'tic' }, deps(tools, model, t.now));
    expect((await readThread(id)).some((entry) => entry.untrusted)).toBe(false);
  });
});
