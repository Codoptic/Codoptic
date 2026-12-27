import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const runs = vi.hoisted(() => ({ list: [] as Array<Record<string, unknown>> }));
vi.mock('@/lib/code-space/runtime/runIndex', () => ({ listRunRecords: async () => runs.list }));
vi.mock('@/lib/code-space/runtime/runClients', () => ({ listActiveRuns: () => [] }));
vi.mock('@/lib/code-space/runtime/pendingToolApproval', () => ({ listParkedToolCalls: () => [] }));
vi.mock('@/lib/code-space/runtime/conversationList', () => ({ archivedIds: async () => new Set(), pinnedIds: async () => new Set(), asListed: async (list: unknown) => list }));

import { GET } from '../route';

const home = mkdtempSync(path.join(os.tmpdir(), 'codoptic-recent-'));
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe('the list of conversations', () => {
  it('opens a run made in its own copy on the project it came from, and says when a folder is gone', async () => {
    const run = (sessionId: string, more: Record<string, unknown>) => ({ sessionId, runId: `run:${sessionId}`, projectName: 'shop', title: 'Work', mode: 'code', state: 'done', startedAt: 1, updatedAt: 2, ...more });
    runs.list = [
      run('copy', { projectRoot: '/not/there/worktrees/copy', homeRoot: home, ownCopy: true }),
      run('plain', { projectRoot: home }),
      run('gone', { projectRoot: '/not/there/shop' }),
    ];
    const { conversations } = (await (await GET()).json()) as { conversations: Array<{ sessionId: string; projectRoot: string; folderGone?: boolean }> };
    expect(conversations.map(({ sessionId, projectRoot, folderGone }) => [sessionId, projectRoot, folderGone])).toEqual([
      ['copy', home, undefined],
      ['plain', home, undefined],
      ['gone', '/not/there/shop', true],
    ]);
  });
});
