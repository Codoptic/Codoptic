// @vitest-environment node
/** A private chat: nothing learned or remembered from it, out of history and search, and removed once a new chat starts. */
import { describe, expect, it } from 'vitest';
import { learnFrom } from '../learn';
import { runTic } from '../loop';
import { conversationEntries, pastConversations } from '../conversations';
import { startFresh } from '../service';
import { firstTic, readCheckpoint, readState, readThread, writeCheckpoint } from '../store';
import { coreTools } from '../tools/core';
import { call, clock, scripted, turn, useStateDir } from './adversary-harness';

useStateDir();

const searchHistory = (ticId: string, query: string) => {
  const tool = coreTools().find((item) => item.spec.name === 'search_history')!;
  return tool.run({ query }, { ticId, via: 'mac' });
};

describe('a private chat learns and remembers nothing', () => {
  it('the person’s words in a private chat are not learned from', async () => {
    const tic = await firstTic();
    const t = clock();
    await startFresh(tic.id, true);
    await runTic(tic.id, { text: 'My name is Ada and I like tea', via: 'phone' }, { tools: [], model: scripted([turn('Noted.')]).model, now: t.now });
    const learning = scripted([turn('', [call('l1', 'learned', { items: ['The person is called Ada'] })])]);
    const result = await learnFrom(tic.id, { model: learning.model, now: t.now });
    expect(result).toEqual({ learned: 0, skipped: 'private chat' });
    expect(learning.seen).toHaveLength(0);
    expect((await readState(tic.id)).memory).toEqual([]);
  });

  it('the remember tool saves nothing from a private chat', async () => {
    const tic = await firstTic();
    const t = clock();
    await startFresh(tic.id, true);
    await runTic(tic.id, { text: 'remember that I am Ada', via: 'phone' }, {
      tools: coreTools(),
      model: scripted([turn('', [call('m1', 'remember', { text: 'The person is called Ada' })]), turn('Done.')]).model,
      now: t.now,
    });
    expect((await readState(tic.id)).memory).toEqual([]);
  });

  it('a private chat is left out of history search while it is open', async () => {
    const tic = await firstTic();
    const t = clock();
    await runTic(tic.id, { text: 'the pineapple plan', via: 'phone' }, { tools: [], model: scripted([turn('Ok.')]).model, now: t.now });
    await startFresh(tic.id, true);
    await runTic(tic.id, { text: 'the mango secret', via: 'phone' }, { tools: [], model: scripted([turn('Ok.')]).model, now: t.now });
    expect(await searchHistory(tic.id, 'mango')).toMatchObject({ text: 'Nothing matches, in this conversation or earlier ones.' });
    expect((await searchHistory(tic.id, 'pineapple')).text).toContain('pineapple plan');
  });
});

describe('a private chat ends for good when the next chat starts', () => {
  it('it is not listed as a past conversation, and cannot be opened from history', async () => {
    const tic = await firstTic();
    const t = clock();
    await runTic(tic.id, { text: 'an ordinary chat', via: 'phone' }, { tools: [], model: scripted([turn('Ok.')]).model, now: t.now });
    await startFresh(tic.id, true);
    await runTic(tic.id, { text: 'a private question', via: 'phone' }, { tools: [], model: scripted([turn('Ok.')]).model, now: t.now });
    await startFresh(tic.id, false);
    const thread = await readThread(tic.id);
    const listed = pastConversations(thread);
    expect(listed.map((item) => item.title)).toEqual(['an ordinary chat']);
    expect(conversationEntries(thread, thread.find((entry) => entry.incognito)?.id ?? 'none')).toBeNull();
  });

  it('the words of the ended private chat are removed from this Mac', async () => {
    const tic = await firstTic();
    const t = clock();
    await startFresh(tic.id, true);
    await runTic(tic.id, { text: 'a private question about mango', via: 'phone' }, { tools: [], model: scripted([turn('Ok.')]).model, now: t.now });
    expect((await readThread(tic.id)).some((entry) => entry.text.includes('mango'))).toBe(true);
    await startFresh(tic.id, false);
    expect((await readThread(tic.id)).some((entry) => entry.text.includes('mango'))).toBe(false);
  });

  it('the notes kept for an ended private chat are removed with it', async () => {
    const tic = await firstTic();
    await startFresh(tic.id, true);
    const marker = (await readThread(tic.id)).find((entry) => entry.incognito)!;
    await writeCheckpoint(tic.id, { from: marker.id, upTo: marker.id, text: 'Ada, mango', private: false, untrusted: false, at: 0 });
    await startFresh(tic.id, false);
    expect(await readCheckpoint(tic.id)).toBeNull();
  });
});
