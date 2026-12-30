/** A yes that waits: the model is told, in a form the person never sees, not to ask again; the person sees one plain sentence. */
import { describe, expect, it } from 'vitest';
import { runTic, WAITING } from '../loop';
import { visibleEntries } from '../conversations';
import { firstTic, readThread } from '../store';
import { call, clock, makeTool, Run, scripted, standardTools, turn, useStateDir } from './adversary-harness';

useStateDir();

describe('a turn that waits for a yes', () => {
  it('gives the model an instruction not to call again, and shows the person the plain sentence only', async () => {
    const tic = await firstTic();
    const t = clock();
    const runs: Run[] = [];
    const tools = standardTools(runs, [makeTool('mail_many', 'send', runs)]);
    const { model, seen } = scripted([turn('', [call('m1', 'mail_many', { to: ['sam@example.com'] })]), turn('A yes is needed for that.')]);
    await runTic(tic.id, { text: 'mail sam', via: 'phone' }, { tools, model, now: t.now });

    expect(runs).toEqual([]);
    const sentToModel = seen[1]!.messages.flatMap((item) => item.toolResults ?? []).map((result) => result.content).join('\n');
    expect(sentToModel).toMatch(/Do not call this tool again/);
    expect(sentToModel).not.toBe(WAITING);

    const shownToPerson = visibleEntries(await readThread(tic.id)).map((entry) => entry.text).join('\n');
    expect(shownToPerson).toContain(WAITING);
    expect(shownToPerson).not.toMatch(/Do not call|do not try another way|Waiting for your yes: /);
  });
});
