import { describe, expect, it } from 'vitest';
import {
  basename,
  buildPendingDiffFromEvent,
  createSession,
  dirname,
  extractChangedLineNumbers,
  fromSessionPendingDiff,
  joinPathSegments,
  mergeById,
  nowId,
  parentPath,
  projectNameFromPath,
  readAgentErrorResponse,
  statusForRuntimePhase,
  toSessionPendingDiff,
} from '../workspace/helpers';

describe('path helpers', () => {
  it('derives names and parents from posix and windows style paths', () => {
    expect(projectNameFromPath('/a/b/repo/')).toBe('repo');
    expect(dirname('src/lib/a.ts')).toBe('src/lib');
    expect(dirname('a.ts')).toBe('');
    expect(basename('src/lib/a.ts')).toBe('a.ts');
    expect(parentPath('C:\\a\\b')).toBe('C:/a');
    expect(parentPath('/a/b')).toBe('/a');
    expect(parentPath('/a')).toBe('/');
    expect(parentPath('a')).toBe('');
  });

  it('joins path segments without doubling separators', () => {
    expect(joinPathSegments('/a/b/', '/c')).toBe('/a/b/c');
    expect(joinPathSegments('/', 'c')).toBe('/c');
    expect(joinPathSegments('', 'c')).toBe('c');
    expect(joinPathSegments('.', 'c')).toBe('c');
  });
});

describe('mergeById', () => {
  it('keeps current entries and appends only unseen ids', () => {
    const merged = mergeById([{ id: 'a', v: 1 }], [{ id: 'a', v: 2 }, { id: 'b', v: 3 }, { id: 'b', v: 4 }]);
    expect(merged).toEqual([{ id: 'a', v: 1 }, { id: 'b', v: 3 }]);
  });
});

describe('extractChangedLineNumbers', () => {
  it('maps added lines to new-file line numbers and skips removals', () => {
    const diff = ['--- a/x', '+++ b/x', '@@ -1,3 +1,4 @@', ' keep', '-gone', '+added', ' keep2', '+tail'].join('\n');
    expect(extractChangedLineNumbers(diff)).toEqual([2, 4]);
    expect(extractChangedLineNumbers(undefined)).toEqual([]);
    expect(extractChangedLineNumbers('no hunk header')).toEqual([]);
  });
});

describe('pending diff conversions', () => {
  it('round-trips through the persisted session shape', () => {
    const diff = buildPendingDiffFromEvent({
      diffId: 'd1',
      filePath: 'a.ts',
      oldContent: 'a\n',
      newContent: 'b\n',
      unifiedDiff: '@@ -1 +1 @@\n-a\n+b',
    });
    expect(diff.hunkStatus).toEqual({});
    expect(diff.hunks.length).toBeGreaterThan(0);
    const stored = toSessionPendingDiff({ ...diff, applyingHunkId: 'h', error: 'x' });
    expect(stored).not.toHaveProperty('applyingHunkId');
    expect(fromSessionPendingDiff(stored)).toEqual(diff);
  });
});

describe('statusForRuntimePhase', () => {
  it('maps runtime phases and falls back otherwise', () => {
    expect(statusForRuntimePhase('awaiting_patch_review', 'running')).toBe('waiting_review');
    expect(statusForRuntimePhase('validating', 'running')).toBe('checking');
    expect(statusForRuntimePhase('verified', 'running')).toBe('verified');
    expect(statusForRuntimePhase('nonsense', 'running')).toBe('running');
    expect(statusForRuntimePhase(undefined, 'blocked')).toBe('blocked');
  });
});

describe('ids and sessions', () => {
  it('generates prefixed unique ids', () => {
    expect(nowId('msg')).toMatch(/^msg:\d+:[a-z0-9]+$/);
    expect(nowId('msg')).not.toBe(nowId('msg'));
  });

  it('creates an idle session bound to a project', () => {
    const session = createSession('p1', 'Title', 'fresh-start');
    expect(session).toMatchObject({ projectId: 'p1', title: 'Title', status: 'idle', mode: 'fresh-start', messages: [] });
  });
});

describe('readAgentErrorResponse', () => {
  it('prefers a JSON error, then text, then a status message', async () => {
    expect(await readAgentErrorResponse(new Response(JSON.stringify({ error: 'bad key' }), { status: 400 }))).toBe('bad key');
    expect(await readAgentErrorResponse(new Response('plain failure', { status: 500 }))).toBe('plain failure');
    expect(await readAgentErrorResponse(new Response('', { status: 502 }))).toBe('Agent request failed with HTTP 502.');
  });
});
