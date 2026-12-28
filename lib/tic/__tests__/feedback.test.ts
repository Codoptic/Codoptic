/** Good and bad marks on Tic's replies: kept on the reply, reasons passed on to the prompt, private ones kept from cloud models. */
import { describe, expect, it } from 'vitest';
import { scripted, turn, useStateDir } from './adversary-harness';
import { runTic } from '../loop';
import { rateReply, feedbackFacts } from '../feedback';
import { systemPrompt } from '../context';
import { appendEntry, firstTic, readThread } from '../store';
import { FEEDBACK_FACTS_MAX, FEEDBACK_REASON_MAX, type Entry, type Feedback, type TicProfile } from '../types';
import { performTicAction, TicActionSchema } from '../api';

useStateDir();

const bad = (reason?: string): Feedback => ({ rating: 'bad', ...(reason ? { reason } : {}), at: 1 });
const reply = (text: string, extra: Partial<Entry> = {}): Entry => ({ id: `e_${text}`, at: 1, role: 'tic', text, ...extra });

describe('rateReply stores the mark on the reply, on this Mac', () => {
  it('marks a Tic reply good, then clears it', async () => {
    const tic = await firstTic();
    const saved = await appendEntry(tic.id, { role: 'tic', text: 'Done.' });

    expect(await rateReply(tic.id, saved.id, 'good')).toEqual({ ok: true });
    expect((await readThread(tic.id)).find((entry) => entry.id === saved.id)?.feedback).toMatchObject({ rating: 'good' });

    expect(await rateReply(tic.id, saved.id, null)).toEqual({ ok: true });
    expect((await readThread(tic.id)).find((entry) => entry.id === saved.id)?.feedback).toBeUndefined();
  });

  it('keeps the reason for a bad mark, trimmed and bounded, and drops it for good', async () => {
    const tic = await firstTic();
    const saved = await appendEntry(tic.id, { role: 'tic', text: 'Here is a long list.' });
    const long = `  ${'x'.repeat(FEEDBACK_REASON_MAX + 50)}  `;

    await rateReply(tic.id, saved.id, 'bad', long);
    const stored = (await readThread(tic.id)).find((entry) => entry.id === saved.id)!.feedback!;
    expect(stored.rating).toBe('bad');
    expect(stored.reason).toHaveLength(FEEDBACK_REASON_MAX);

    await rateReply(tic.id, saved.id, 'good', 'ignored');
    expect((await readThread(tic.id)).find((entry) => entry.id === saved.id)?.feedback).toMatchObject({ rating: 'good' });
    expect((await readThread(tic.id)).find((entry) => entry.id === saved.id)?.feedback?.reason).toBeUndefined();
  });

  it('refuses a message the person wrote, and an unknown reply', async () => {
    const tic = await firstTic();
    const mine = await appendEntry(tic.id, { role: 'you', text: 'Hello' });
    expect((await rateReply(tic.id, mine.id, 'good')).ok).toBe(false);
    expect((await rateReply(tic.id, 'e_missing', 'good')).ok).toBe(false);
  });

  it('is reachable through the Tic action, with a strict schema', async () => {
    const tic = await firstTic();
    const saved = await appendEntry(tic.id, { role: 'tic', text: 'Sure.' });
    const done = await performTicAction({ do: 'feedback', tic: tic.id, entry: saved.id, rating: 'bad', reason: 'Too long.' }, 'mac');
    expect(done).toEqual({ ok: true });
    expect((await readThread(tic.id)).find((entry) => entry.id === saved.id)?.feedback?.reason).toBe('Too long.');
    // The route validates with the schema: an unknown field or an over-long reason is refused.
    expect(TicActionSchema.safeParse({ do: 'feedback', tic: tic.id, entry: saved.id, rating: 'bad', extra: 1 }).success).toBe(false);
    expect(TicActionSchema.safeParse({ do: 'feedback', tic: tic.id, entry: saved.id, rating: 'bad', reason: 'x'.repeat(FEEDBACK_REASON_MAX + 1) }).success).toBe(false);
    expect(TicActionSchema.safeParse({ do: 'feedback', tic: tic.id, entry: saved.id, rating: null }).success).toBe(true);
  });
});

describe('feedbackFacts passes the person’s reasons to the prompt', () => {
  it('uses only reasons for bad marks, newest first, without repeats', () => {
    const entries = [
      reply('a', { feedback: bad('Too long.') }),
      reply('b', { feedback: { rating: 'good', at: 1 } }),
      reply('c', { feedback: bad('Use my first name.') }),
      reply('d', { feedback: bad('Too long.') }),
      reply('e', { feedback: bad() }),
    ];
    expect(feedbackFacts(entries, { cloud: false })).toEqual(['Too long.', 'Use my first name.']);
  });

  it('is bounded in number', () => {
    const entries = Array.from({ length: FEEDBACK_FACTS_MAX + 5 }, (_, index) => reply(`r${index}`, { feedback: bad(`Reason ${index}`) }));
    expect(feedbackFacts(entries, { cloud: false })).toHaveLength(FEEDBACK_FACTS_MAX);
  });

  it('leaves private replies out for a cloud model, and keeps them for a local one', () => {
    const entries = [reply('p', { private: true, feedback: bad('Mail summary was wrong.') }), reply('o', { feedback: bad('Shorter, please.') })];
    expect(feedbackFacts(entries, { cloud: true })).toEqual(['Shorter, please.']);
    expect(feedbackFacts(entries, { cloud: false })).toEqual(['Shorter, please.', 'Mail summary was wrong.']);
  });
});

describe('the prompt carries the reasons', () => {
  const tic: TicProfile = { id: 'tic_1', name: 'Tic', colour: 'blue', about: '', createdAt: 1 };

  it('adds the reasons as the person’s own words, and nothing when there are none', () => {
    const now = new Date('2026-12-28T09:00:00+11:00');
    const with_ = systemPrompt({ tic, now, memory: [], tasks: [], feedback: ['Too long.'] });
    expect(with_).toContain('marked earlier replies as wrong');
    expect(with_).toContain('- Too long.');
    expect(systemPrompt({ tic, now, memory: [], tasks: [] })).not.toContain('marked earlier replies');
  });
});

describe('the next turn hears the reason', () => {
  it('puts a reason from an earlier reply into the prompt the model gets', async () => {
    const tic = await firstTic();
    await appendEntry(tic.id, { role: 'you', text: 'How do I plan a day?' });
    const saved = await appendEntry(tic.id, { role: 'tic', text: 'Here is a very long answer.' });
    await rateReply(tic.id, saved.id, 'bad', 'Keep it to two lines.');
    const model = scripted([turn('Short.')]);

    await runTic(tic.id, { text: 'Plan my day', via: 'mac' }, { model: model.model, tools: [] });

    expect(model.seen[0]!.messages[0]!.content).toContain('- Keep it to two lines.');
  });
});
