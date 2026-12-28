/** The Mac route: a view, one past conversation, and a live feed that answers as text/event-stream. */
import { describe, expect, it, vi } from 'vitest';
import { GET } from '../../../app/api/tic/route';
import { appendEntry, firstTic } from '../store';
import { useStateDir } from './adversary-harness';

vi.mock('@/lib/remote/push', () => ({ pushToPhones: async () => 0 }));
useStateDir();

describe('GET /api/tic', () => {
  it('returns the view with the list of past conversations', async () => {
    const tic = await firstTic();
    await appendEntry(tic.id, { role: 'you', text: 'Old question' });
    await appendEntry(tic.id, { role: 'note', text: 'Started a new conversation.', fresh: true });
    await appendEntry(tic.id, { role: 'you', text: 'New question' });
    const body = await (await GET(new Request(`http://localhost/api/tic?tic=${tic.id}`))).json();
    expect(body.conversations).toHaveLength(1);
    expect(body.conversations[0].title).toBe('Old question');
    expect(body.queued).toEqual([]);
    expect(body.live).toBeNull();
    expect(body.entries.map((entry: { text: string }) => entry.text)).toContain('New question');
  });

  it('returns one past conversation by its id', async () => {
    const tic = await firstTic();
    const first = await appendEntry(tic.id, { role: 'you', text: 'Old question' });
    await appendEntry(tic.id, { role: 'tic', text: 'Old answer' });
    await appendEntry(tic.id, { role: 'note', text: 'Started a new conversation.', fresh: true });
    const body = await (await GET(new Request(`http://localhost/api/tic?tic=${tic.id}&conversation=${first.id}`))).json();
    expect(body.entries.map((entry: { text: string }) => entry.text)).toEqual(['Old question', 'Old answer']);
  });

  it('answers ?stream=1 with an event stream whose first frame is the view', async () => {
    const tic = await firstTic();
    const controller = new AbortController();
    const response = await GET(new Request(`http://localhost/api/tic?tic=${tic.id}&stream=1`, { signal: controller.signal }));
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const reader = response.body!.getReader();
    const { value } = await reader.read();
    const text = new TextDecoder().decode(value);
    expect(text.startsWith('data: ')).toBe(true);
    expect(JSON.parse(text.slice(6).split('\n\n')[0]!).type).toBe('view');
    await reader.cancel();
    controller.abort();
  });
});
