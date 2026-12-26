// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { RunFeed } from '../feed';

const start = (feed: RunFeed, at: number) => feed.add({ type: 'page.event', createdAt: at, payload: { type: 'tool_start', toolCallId: 'c1', tool: 'run_command', input: { command: 'npm test' } } } as never);
const chunk = (feed: RunFeed, at: number, text: string) => feed.add({ type: 'terminal.output', createdAt: at, payload: { toolCallId: 'c1', chunk: text, stream: 'stdout' } } as never);

describe('the end of a running command, on the phone', () => {
  it('shows the last lines of a running step, and no more than twelve lines', () => {
    const feed = new RunFeed();
    start(feed, 1_000);
    chunk(feed, 2_000, Array.from({ length: 30 }, (_, index) => `line ${index}`).join('\n') + '\n');
    const step = feed.items.find((item) => item.kind === 'steps')!.steps![0]!;
    expect(step.state).toBe('running');
    const lines = step.detail!.split('\n');
    expect(lines).toHaveLength(12);
    expect(lines.at(-1)).toBe('line 29');
  });

  it('keeps the step to at most one update a second while output is fast', () => {
    const feed = new RunFeed();
    start(feed, 1_000);
    chunk(feed, 2_000, 'first\n');
    chunk(feed, 2_300, 'second\n');
    expect(feed.items.find((item) => item.kind === 'steps')!.steps![0]!.detail).toBe('first');
    chunk(feed, 3_100, 'third\n');
    expect(feed.items.find((item) => item.kind === 'steps')!.steps![0]!.detail).toBe('first\nsecond\nthird');
  });

  it('ignores output for a command that is not running here', () => {
    const feed = new RunFeed();
    chunk(feed, 2_000, 'orphan\n');
    expect(feed.items).toHaveLength(0);
  });
});
