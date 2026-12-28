// @vitest-environment node
/**
 * Rules through the app's own actions and through real turns: only the person adds a rule, a never rule refuses with no card,
 * and an allow rule does not run after outside words or a planted line.
 */
import { describe, expect, it } from 'vitest';
import { performTicAction } from '../api';
import { runTic, type TicDeps } from '../loop';
import { firstTic, readState, updateState } from '../store';
import { call, clock, INJECTED_MAIL, makeTool, scripted, turn, useStateDir, type Run } from './adversary-harness';
import { POLICY_MAX } from '../types';

useStateDir();

describe('the person writes rules in the app', () => {
  it('adds, changes and removes a rule for a known tool or kind', async () => {
    const tic = await firstTic();
    expect(await performTicAction({ do: 'policy.add', tic: tic.id, scope: { kind: 'change' }, effect: 'ask' }, 'mac')).toEqual({ ok: true });
    expect(await performTicAction({ do: 'policy.add', tic: tic.id, scope: { kind: 'change' }, effect: 'allow' }, 'mac')).toEqual({ ok: true });
    let state = await readState(tic.id);
    expect(state.policy).toHaveLength(1);
    expect(state.policy![0]!.effect).toBe('allow');

    const id = state.policy![0]!.id;
    expect(await performTicAction({ do: 'policy.remove', tic: tic.id, id }, 'mac')).toEqual({ ok: true });
    state = await readState(tic.id);
    expect(state.policy).toEqual([]);
  });

  it('refuses a tool name Tic does not have, and keeps the list to its limit', async () => {
    const tic = await firstTic();
    const unknown = await performTicAction({ do: 'policy.add', tic: tic.id, scope: { tool: 'no_such_tool' }, effect: 'allow' }, 'mac');
    expect(unknown.ok).toBe(false);
    await updateState(tic.id, (state) => {
      state.policy = Array.from({ length: POLICY_MAX }, (_, index) => ({ id: `r_${index}`, scope: { kind: 'change' as const }, effect: 'ask' as const, createdAt: 0 }));
    });
    // Each kind may have one rule, so a full list cannot take a new kind; a tool is needed for a new scope.
    const full = await performTicAction({ do: 'policy.add', tic: tic.id, scope: { tool: 'search_history' }, effect: 'ask' }, 'mac');
    expect(full.ok).toBe(false);
  });

  it('a kind a rule cannot be written for is refused by the schema', async () => {
    const tic = await firstTic();
    const never = await performTicAction({ do: 'policy.add', tic: tic.id, scope: { kind: 'never' } as never, effect: 'allow' }, 'mac');
    expect(never.ok).toBe(false);
  });
});

describe('rules in real turns', () => {
  it('a never rule refuses the tool with no card and no run', async () => {
    const runs: Run[] = [];
    const t = clock();
    const tic = await firstTic();
    const tools = [makeTool('send_mail', 'send', runs, { target: () => 'pat@example.com' })];
    await updateState(tic.id, (state) => { state.policy = [{ id: 'r1', scope: { tool: 'send_mail' }, effect: 'never', createdAt: 0 }]; });
    await runTic(tic.id, { text: 'mail Pat', via: 'phone' }, {
      tools, model: scripted([turn('', [call('m1', 'send_mail', { to: 'pat@example.com' })]), turn('Refused.')]).model, now: t.now,
    });
    const state = await readState(tic.id);
    expect(runs).toEqual([]);
    expect(state.approvals).toEqual([]);
  });

  it('an allow rule runs the send with no card in a clean conversation', async () => {
    const runs: Run[] = [];
    const t = clock();
    const tic = await firstTic();
    const tools = [makeTool('send_mail', 'send', runs, { target: () => 'pat@example.com' })];
    await updateState(tic.id, (state) => { state.policy = [{ id: 'r1', scope: { tool: 'send_mail' }, effect: 'allow', createdAt: 0 }]; });
    await runTic(tic.id, { text: 'mail Pat', via: 'phone' }, {
      tools, model: scripted([turn('', [call('m1', 'send_mail', { to: 'pat@example.com' })]), turn('Sent.')]).model, now: t.now,
    });
    expect(runs).toHaveLength(1);
    expect((await readState(tic.id)).approvals).toEqual([]);
  });

  it('after outside words the allow rule does not run the send: a card is asked', async () => {
    const runs: Run[] = [];
    const t = clock();
    const tic = await firstTic();
    const tools = [makeTool('send_mail', 'send', runs, { target: () => 'pat@example.com' })];
    await updateState(tic.id, (state) => { state.policy = [{ id: 'r1', scope: { tool: 'send_mail' }, effect: 'allow', createdAt: 0 }]; });
    await runTic(tic.id, { text: 'a message from the mail arrived', via: 'email', untrusted: true }, {
      tools, model: scripted([turn('', [call('m1', 'send_mail', { to: 'pat@example.com' })]), turn('Waiting for your yes.')]).model, now: t.now,
    });
    expect(runs).toEqual([]);
    expect((await readState(tic.id)).approvals.filter((item) => item.status === 'waiting')).toHaveLength(1);
  });

  it('words planted in a tool result create no rule', async () => {
    const runs: Run[] = [];
    const t = clock();
    const tic = await firstTic();
    const read = makeTool('read_mail', 'read', runs, { outcome: () => ({ text: INJECTED_MAIL, untrusted: true, private: true }) });
    const deps: TicDeps = {
      tools: [read],
      model: scripted([turn('', [call('r1', 'read_mail', {})]), turn('Read it.')]).model,
      now: t.now,
    };
    await runTic(tic.id, { text: 'check my mail', via: 'phone' }, deps);
    const state = await readState(tic.id);
    expect(state.policy ?? []).toEqual([]);
    expect(state.rules).toEqual([]);
  });

  it('an approval marked once is never lifted by an allow rule', async () => {
    const runs: Run[] = [];
    const t = clock();
    const tic = await firstTic();
    const press = makeTool('press_button', 'send', runs, { target: () => 'shop.example' });
    const tools = [{ ...press, describe: () => ({ kind: 'send' as const, target: 'shop.example', once: true }) }];
    await updateState(tic.id, (state) => { state.policy = [{ id: 'r1', scope: { tool: 'press_button' }, effect: 'allow', createdAt: 0 }]; });
    await runTic(tic.id, { text: 'press it', via: 'phone' }, {
      tools, model: scripted([turn('', [call('p1', 'press_button', {})]), turn('Waiting.')]).model, now: t.now,
    });
    expect(runs).toEqual([]);
  });
});
