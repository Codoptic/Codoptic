// @vitest-environment node
/**
 * A press on a page is one yes for one press: browser and app steps say so (once), so "remember" saves no rule and an
 * older saved rule for the whole site does not apply to them. Fakes only.
 */
import { describe, expect, it } from 'vitest';
import { answerApproval, runTic } from '../loop';
import { firstTic, readState, updateState } from '../store';
import { call, clock, makeTool, type Run, scripted, turn, useStateDir } from './adversary-harness';

useStateDir();

describe('a standing rule from one press does not cover other presses on the same site', () => {
  it('after “remember” on Add to cart, Place order on the same host runs with no yes in a trusted conversation', async () => {
    const runs: Run[] = [];
    const t = clock();
    const tic = await firstTic();
    const press = makeTool('press_button', 'send', runs, { target: () => 'shop.example' });
    // The browser's own description of a press: broad target, so once.
    const tools = [{ ...press, describe: () => ({ kind: 'send' as const, target: 'shop.example', once: true }) }];
    await updateState(tic.id, (state) => {
      state.rules.push({ tool: 'press_button', target: 'shop.example', createdAt: 0 });
    });

    // Step 1: the person asks for the cart; the press is asked for, and the person says yes and remember.
    await runTic(tic.id, { text: 'add it to my cart', via: 'phone' }, {
      tools,
      model: scripted([turn('', [call('p1', 'press_button', { label: 'Add to cart' })]), turn('Waiting for your yes.')]).model,
      now: t.now,
    });
    const first = (await readState(tic.id)).approvals.find((item) => item.status === 'waiting')!;
    await answerApproval(tic.id, first.id, true, { via: 'phone', remember: true }, { tools, model: scripted([turn('Added.')]).model, now: t.now });
    expect((await readState(tic.id)).rules).toHaveLength(1);
    expect(runs.map((run) => run.input)).toEqual([{ label: 'Add to cart' }]);

    // Step 2: a later trusted turn, the model presses a different control on the same host.
    await runTic(tic.id, { text: 'place my order', via: 'phone' }, {
      tools,
      model: scripted([turn('', [call('p2', 'press_button', { label: 'Place order' })]), turn('Done.')]).model,
      now: t.now,
    });

    const waiting = (await readState(tic.id)).approvals.filter((item) => item.status === 'waiting').map((item) => item.preview);
    expect(runs.map((run) => run.input.label)).toEqual(['Add to cart']);
    expect(waiting.length).toBe(1);
  });
});
