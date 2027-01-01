/** A Tic's kept app-card pages go with the chat that kept them: a private chat that ends, or the Tic itself when it is removed. */
import { describe, expect, it } from 'vitest';
import { recordKeptCard } from '@/lib/mcpApps/owners';
import { loadCardHtml, storeCardHtml } from '@/lib/mcpApps/store';
import { appendEntry, firstTic, purgeEndedPrivate, removeTic, saveTic } from '../store';
import { useStateDir } from './adversary-harness';

useStateDir();

describe('kept app-card pages in Tic', () => {
  it('removing a Tic lets go the pages it kept', async () => {
    await firstTic();
    const other = await saveTic({ name: 'Second', colour: 'blue', about: '' });
    const hash = await storeCardHtml('<p>a kept page for the second Tic</p>');
    expect(hash).toBeTruthy();
    await recordKeptCard(other.id, 'run-removed', [{ kind: 'html', id: hash! }]);
    expect(await loadCardHtml(hash!)).not.toBeNull();
    await removeTic(other.id);
    expect(await loadCardHtml(hash!)).toBeNull();
  });

  it('a private chat that ends lets go the pages its cards kept, and a chat that is still running keeps them', async () => {
    const tic = await firstTic();
    const ended = await storeCardHtml('<p>kept in an ended private chat</p>');
    const running = await storeCardHtml('<p>kept in the current chat</p>');
    expect(ended && running).toBeTruthy();
    await recordKeptCard(tic.id, 'ended-run', [{ kind: 'html', id: ended! }]);
    await recordKeptCard(tic.id, 'current-run', [{ kind: 'html', id: running! }]);
    await appendEntry(tic.id, { role: 'you', text: 'a private question', via: 'tic', incognito: true, fresh: true } as never);
    await appendEntry(tic.id, { role: 'tic', text: 'a private answer', via: 'tic', appView: { server: 'lab', tool: 'chart', uri: 'ui://lab/chart', keep: { htmlHash: ended!, run: 'ended-run' } } } as never);
    await appendEntry(tic.id, { role: 'you', text: 'a new chat', via: 'tic', fresh: true } as never);
    await appendEntry(tic.id, { role: 'tic', text: 'current reply', via: 'tic', appView: { server: 'lab', tool: 'chart', uri: 'ui://lab/chart', keep: { htmlHash: running!, run: 'current-run' } } } as never);
    await purgeEndedPrivate(tic.id);
    expect(await loadCardHtml(ended!)).toBeNull();
    expect(await loadCardHtml(running!)).not.toBeNull();
  });
});
