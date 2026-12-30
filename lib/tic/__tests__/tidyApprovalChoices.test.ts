/**
 * The choices a result offers after a yes. A tidy-up needs one yes, and the result it gives offers "Put it back": that choice must
 * reach the person with the words that report the result, not be lost at the yes.
 */
import { describe, expect, it } from 'vitest';
import { answerApproval, runTic } from '../loop';
import { firstTic, readState, readThread } from '../store';
import { call, clock, makeTool, type Run, scripted, turn, useStateDir } from './adversary-harness';

useStateDir();

describe('a result that needed a yes keeps its choices', () => {
  it('offers Put it back under the reply that reports a tidy-up after the yes', async () => {
    const { id } = await firstTic();
    const t = clock();
    const runs: Run[] = [];
    const tools = [
      makeTool('tidy_apply_fake', 'move', runs, {
        preview: () => 'Plan for Downloads: 2 to move.\n- Photos: 2\n\na.jpg \u2192 Photos/a.jpg\nb.jpg \u2192 Photos/b.jpg',
        outcome: () => ({ text: '**Tidied 2 files in Downloads.**', choices: { options: ['Put it back'], multi: false } }),
      }),
    ];
    const asking = scripted([turn('', [call('a1', 'tidy_apply_fake', { folder: 'Downloads' })]), turn('Ready when you are.')]);
    await runTic(id, { text: 'Tidy up Downloads', via: 'phone' }, { tools, model: asking.model, now: t.now });
    const approval = (await readState(id)).approvals.find((item) => item.status === 'waiting')!;

    const after = scripted([turn('Tidied 2 files in Downloads.')]);
    const answered = await answerApproval(id, approval.id, true, { via: 'phone' }, { tools, model: after.model, now: t.now });

    expect(runs).toHaveLength(1);
    expect(answered.ok).toBe(true);
    expect(answered.ok && answered.reply?.choices).toEqual({ options: ['Put it back'], multi: false });
    // The choice is kept on the saved reply, so it is still there after the page is reloaded.
    const saved = (await readThread(id)).find((entry) => entry.id === (answered.ok ? answered.reply?.id : ''));
    expect(saved?.choices).toEqual({ options: ['Put it back'], multi: false });
    // The conversation records the yes in one line; the whole plan ran together there as one paragraph. The model still reads all of it.
    const record = (await readThread(id)).find((entry) => entry.approvalId === approval.id && entry.shown);
    expect(record?.shown).toBe('Approved and done: Plan for Downloads: 2 to move.');
    expect(record?.text).toContain('b.jpg \u2192 Photos/b.jpg');
  });
});
