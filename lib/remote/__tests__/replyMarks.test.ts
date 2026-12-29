import { describe, expect, it } from 'vitest';
import { RunFeed } from '../feed';

const event = (type: string, payload: unknown, sequence?: number) => ({ type, payload, createdAt: 1, sequence }) as never;

describe('RunFeed: suggested next messages, reply marks and steer notes', () => {
  it('puts the suggested next messages on the finished reply', () => {
    const feed = new RunFeed();
    feed.add(event('message.assistant.completed', { content: 'All tests pass.' }));
    feed.add(event('run.completed', { status: 'verified', followUps: ['Run the linter', 'Show the diff'] }));
    expect(feed.items.filter((item) => item.kind === 'agent').at(-1)).toMatchObject({ followUps: ['Run the linter', 'Show the diff'] });
  });

  it('shows a Good or Bad mark stored as a reply event, after a reload as well', () => {
    const feed = new RunFeed();
    feed.add(event('message.assistant.completed', { content: 'Done.' }));
    feed.add(event('reply.feedback', { rating: 'bad', reason: 'It skipped the tests' }));
    expect(feed.items.filter((item) => item.kind === 'agent').at(-1)).toMatchObject({ mark: { rating: 'bad', reason: 'It skipped the tests' } });
  });

  it('keeps the short line as the bubble and the note with it, for the export too', () => {
    const feed = new RunFeed();
    feed.add(event('user.steering', { messages: [{ text: 'What are you doing now?', note: 'Answer in two or three plain sentences.', mode: 'queue' }] }));
    expect(feed.items.at(-1)).toMatchObject({ kind: 'you', text: 'What are you doing now?', note: 'Answer in two or three plain sentences.' });
  });
});

describe('the note for the agent, after a reload and in the export', () => {
  it('exports the person’s words with the note sent with them', async () => {
    const { exportedText } = await import('../feed');
    expect(exportedText({ text: 'Test it now', note: 'Tell me the result in one sentence.' })).toBe('Test it now\n\n*Note for the agent: Tell me the result in one sentence.*');
    expect(exportedText({ text: 'Plain message' })).toBe('Plain message');
  });

  it('gives the model the note as a note, not as the person’s words', async () => {
    const { noteMessageContent } = await import('@/lib/code-space/runtime/sessionContinuation');
    expect(noteMessageContent('Answer in two sentences.')).toBe("Note for you, not the person's words: Answer in two sentences.");
  });
});
