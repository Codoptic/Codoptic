import { describe, expect, it } from 'vitest';
import { MAX_PATCH_HISTORY_ENTRIES, appendPatchHistory, appendRunFeedEvent } from '../agentRunFeed';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import type { AgentRunFeedEntry } from '@/lib/code-space/core';

describe('agentRunFeed', () => {
  it('projects progress, patch, terminal, and validation events into feed entries', () => {
    const patchEvent: AgentSSEEvent = {
      type: 'patch_history',
      patch: {
        patchId: 'patch-1',
        batchId: 'batch-1',
        filePath: 'src/app.ts',
        mode: 'applied',
        status: 'applied',
        added: 2,
        removed: 1,
        hunks: 1,
        diff: '@@ -1 +1 @@\n-old\n+new',
        createdAt: 10,
      },
    };

    const events: AgentSSEEvent[] = [
      { type: 'agent_status', status: { id: 'status-1', title: 'Tracing files', status: 'running', createdAt: 1 } },
      patchEvent,
      { type: 'terminal_chunk', chunk: 'npm test\n', stream: 'stdout', command: 'npm test' },
      { type: 'validation_result', id: 'v1', command: 'npm test', status: 'passed', output: 'ok' },
    ];
    const feed = events.reduce<AgentRunFeedEntry[]>((current, event, index) => appendRunFeedEvent(current, event, index + 1), []);

    expect(feed.map((entry) => entry.kind)).toEqual(['progress', 'patch', 'terminal', 'validation']);
    expect(feed[1]).toMatchObject({ filePath: 'src/app.ts', added: 2, removed: 1 });
    expect(appendPatchHistory([], patchEvent)).toHaveLength(1);
  });

  it('live output of one command is a single row that shows its latest line', () => {
    const feed = [
      { type: 'terminal_chunk', chunk: 'compiling a\ncompiling b\n', stream: 'stdout', command: 'npm run build', toolCallId: 't9' },
      { type: 'terminal_chunk', chunk: 'compiling c\n\n', stream: 'stdout', command: 'npm run build', toolCallId: 't9' },
    ].reduce<AgentRunFeedEntry[]>((current, event, index) => appendRunFeedEvent(current, event as AgentSSEEvent, index + 1), []);
    expect(feed).toHaveLength(1);
    expect(feed[0]).toMatchObject({ kind: 'terminal', title: 'Terminal: npm run build', detail: 'compiling c' });
  });

  it('keeps recoverable tool failures as sanitized progress', () => {
    const feed = appendRunFeedEvent([], {
      type: 'tool_result',
      toolCallId: 'tool-1',
      tool: 'read_file',
      output: 'File not found or unreadable: .agent/tests/run:1/result.test.ts',
      durationMs: 3,
      recoverable: true,
    });

    expect(feed).toHaveLength(1);
    expect(feed[0]).toMatchObject({
      kind: 'progress',
      title: 'Replanning automatically',
      status: 'warning',
    });
    expect(feed[0]?.detail).not.toContain('File not found');
  });

  it('projects structured delegation and memory events into feed entries', () => {
    const feed = [
      {
        type: 'structured_event',
        event: {
          id: 'event-1',
          type: 'subagent.plan.created',
          payload: { reasons: ['large context set'], tasks: [{ role: 'explorer' }] },
          createdAt: 1,
        },
      },
      {
        type: 'structured_event',
        event: {
          id: 'event-2',
          type: 'memory.loaded',
          payload: { paths: ['memories/project-context.md'] },
          createdAt: 2,
        },
      },
    ].reduce<AgentRunFeedEntry[]>((current, event) => appendRunFeedEvent(current, event as AgentSSEEvent), []);

    expect(feed).toHaveLength(2);
    expect(feed[0]?.title).toMatch(/Delegation plan/);
    expect(feed[1]?.title).toMatch(/Loaded 1 project memory/);
  });

  it('sanitizes failed subagent summaries for the user-facing feed', () => {
    const feed = appendRunFeedEvent([], {
      type: 'structured_event',
      event: {
        id: 'event-subagent-failed',
        type: 'subagent.completed',
        payload: {
          role: 'docs-reader',
          success: false,
          summary:
            'attempt_completion(success=false, summary="This docs-reader run is prohibited from editing files, so no source changes were made.")',
        },
        createdAt: 10,
      },
    } as AgentSSEEvent);

    expect(feed).toHaveLength(1);
    expect(feed[0]?.title).toBe('Docs reader needs attention');
    expect(feed[0]?.detail).toBe('This docs-reader run is prohibited from editing files, so no source changes were made.');
    expect(`${feed[0]?.title} ${feed[0]?.detail}`).not.toMatch(/attempt_completion|success=false|summary=/);
  });

  it('caps patch history, keeping the newest entries', () => {
    const patchEvent = (n: number): AgentSSEEvent => ({
      type: 'patch_history',
      patch: {
        patchId: `p${n}`,
        batchId: 'b',
        filePath: `f${n}.ts`,
        mode: 'applied',
        status: 'applied',
        added: 1,
        removed: 0,
        hunks: 1,
        diff: '',
        createdAt: n,
      },
    });
    let history: ReturnType<typeof appendPatchHistory> = [];
    for (let n = 0; n < MAX_PATCH_HISTORY_ENTRIES + 25; n += 1) history = appendPatchHistory(history, patchEvent(n));
    expect(history).toHaveLength(MAX_PATCH_HISTORY_ENTRIES);
    expect(history[0]!.patchId).toBe('p25');
    expect(history[history.length - 1]!.patchId).toBe(`p${MAX_PATCH_HISTORY_ENTRIES + 24}`);
    // Updating an existing entry never grows or reorders the list.
    expect(appendPatchHistory(history, patchEvent(100))).toHaveLength(MAX_PATCH_HISTORY_ENTRIES);
  });

  it('shows a shortened conversation as one quiet line, and at most one shortened-output line in ten minutes', () => {
    const minute = 60_000;
    const trimmed = (id: string, createdAt: number): AgentSSEEvent =>
      ({ type: 'structured_event', event: { id, type: 'context.trimmed', payload: { message: 'Older tool output was shortened to make room.', wiped: 3, freedTokens: 9000 }, createdAt } }) as unknown as AgentSSEEvent;
    let feed: AgentRunFeedEntry[] = [];
    feed = appendRunFeedEvent(feed, trimmed('e1', 0), 0);
    feed = appendRunFeedEvent(feed, trimmed('e2', 5 * minute), 5 * minute);
    feed = appendRunFeedEvent(feed, trimmed('e3', 11 * minute), 11 * minute);
    feed = appendRunFeedEvent(feed, { type: 'structured_event', event: { id: 'e4', type: 'context.compacted', payload: { message: 'Earlier conversation was summarised to make room.' }, createdAt: 12 * minute } } as unknown as AgentSSEEvent, 12 * minute);
    expect(feed.map((item) => item.title)).toEqual(['Older tool output was shortened to make room.', 'Older tool output was shortened to make room.', 'Earlier conversation was summarised to make room.']);
    expect(feed.every((item) => item.kind === 'progress')).toBe(true);
  });
});
