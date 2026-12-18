import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatWithRetry, type ProviderSession } from '@/lib/agent/providers';
import { readRepoFile, type RepoMap, type ScannedFile } from '../../repo/repoScanner';
import type { ImportGraph } from '../../repo/importGraph';
import type { Relevance } from '../classifier';
import type { SseEvent } from '../../../util/stream';
import { analyzeRelevantFiles, quickAnalysisDigest } from '../analysisRunner';

// Model boundary: the summarizer reaches the model only through chatWithRetry.
vi.mock('@/lib/agent/providers', () => ({ chatWithRetry: vi.fn() }));
// Keep the summary cache in memory so tests never write .codoptic-cache to disk.
vi.mock('../cache', () => ({
  readCache: vi.fn(async () => null),
  writeCache: vi.fn(async () => undefined),
  ensureCacheDir: vi.fn(async () => ''),
}));
vi.mock('../../repo/repoScanner', () => ({ readRepoFile: vi.fn() }));

const mockedChat = vi.mocked(chatWithRetry);
const mockedRead = vi.mocked(readRepoFile);

const session = { id: 'test-session', model: 'test-model', apiKey: '' } as unknown as ProviderSession;

const validSummary = JSON.stringify({
  role: 'Runs the thing',
  category: 'service',
  layer: 'service',
  exports: ['run'],
  imports: [],
  surface: ['run()'],
  external_deps: [],
  side_effects: [],
  notes: null,
});

function scanned(path: string): ScannedFile {
  return { path, bytes: 120 } as ScannedFile;
}

function relevance(path: string, score = 0.5): Relevance {
  return { file: scanned(path), score, reasons: [] };
}

function repoMapFor(paths: string[]): RepoMap {
  return {
    root: '/repo',
    files: paths.map(scanned),
    entrypoints: [],
    apiRoutes: [],
    schemas: [],
    infra: [],
    docs: [],
    manifests: [],
    components: [],
    configs: [],
  } as unknown as RepoMap;
}

const importGraph = { files: new Map(), externals: new Map(), edges: [] } as unknown as ImportGraph;

let events: SseEvent[];
const send = (event: SseEvent) => {
  events.push(event);
};
const onRetry = () => () => undefined;

function input(relevant: Relevance[]) {
  return {
    repoMap: repoMapFor(relevant.map((item) => item.file.path)),
    relevant,
    kind: 'architecture' as const,
    focus: '',
    importGraph,
    session,
    send,
    onRetry,
  };
}

beforeEach(() => {
  events = [];
  mockedChat.mockReset();
  mockedRead.mockReset();
  mockedRead.mockImplementation(async (_root: string, path: string) => `export function run() { return '${path}'; }\n`);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('analyzeRelevantFiles', () => {
  it('summarises every selected file with a deep read and rolls them up by folder', async () => {
    mockedChat.mockResolvedValue(validSummary);

    const result = await analyzeRelevantFiles(input([relevance('lib/a/x.ts'), relevance('lib/b/y.ts')]));

    expect(result.budget.tier).toBe(1);
    expect(result.summaries.map((item) => item.path).sort()).toEqual(['lib/a/x.ts', 'lib/b/y.ts']);
    expect(result.summaries.every((item) => item.depth === 'deep')).toBe(true);
    expect(result.summaries[0]?.summary.role).toBe('Runs the thing');
    expect(mockedChat).toHaveBeenCalledTimes(2);
    expect(result.digest.analyzedFiles).toBe(2);
    expect(result.digest.deepFiles).toBe(2);
    expect(result.digest.bypassedFiles).toBe(0);
    expect(result.digest.moduleRollups.map((rollup) => rollup.module).sort()).toEqual(['lib/a', 'lib/b']);

    const stages = events.filter((event) => event.type === 'stage');
    expect(stages[0]).toMatchObject({ type: 'stage', stage: 'summarize', status: 'start' });
    expect(stages.filter((event) => event.type === 'stage' && event.status === 'progress')).toHaveLength(2);
    expect(stages.at(-1)).toMatchObject({ status: 'done', message: 'Analyzed 2 files, rolled up 2 modules' });
  });

  it('returns an empty digest without calling the model when no files are relevant', async () => {
    const result = await analyzeRelevantFiles(input([]));

    expect(result.summaries).toEqual([]);
    expect(result.assignments).toEqual([]);
    expect(result.digest.totalRelevantFiles).toBe(0);
    expect(result.digest.analyzedFiles).toBe(0);
    expect(result.digest.moduleRollups).toEqual([]);
    expect(mockedChat).not.toHaveBeenCalled();
    expect(mockedRead).not.toHaveBeenCalled();
    expect(events.at(-1)).toMatchObject({ type: 'stage', status: 'done', message: 'Analyzed 0 files, rolled up 0 modules' });
  });

  it('feeds malformed model output back as repair feedback and accepts the next valid answer', async () => {
    vi.useFakeTimers();
    mockedChat.mockResolvedValueOnce('this is not json at all').mockResolvedValueOnce(validSummary);

    const pending = analyzeRelevantFiles(input([relevance('lib/a/x.ts')]));
    await vi.runAllTimersAsync();
    const result = await pending;

    expect(result.summaries).toHaveLength(1);
    expect(mockedChat).toHaveBeenCalledTimes(2);
    const repairMessages = JSON.stringify(mockedChat.mock.calls[1]?.[1]);
    expect(repairMessages).toContain('could not be parsed or validated');
  });

  it('fails the whole analysis once malformed output exhausts the retry budget', async () => {
    vi.useFakeTimers();
    mockedChat.mockResolvedValue('{"role": 42}');

    const pending = analyzeRelevantFiles(input([relevance('lib/a/x.ts')]));
    const assertion = expect(pending).rejects.toThrow();
    await vi.runAllTimersAsync();
    await assertion;

    // One attempt plus the default 8 retries from withRetry.
    expect(mockedChat).toHaveBeenCalledTimes(9);
  });

  it('keeps going when one file never produces valid output, using a signature summary for it', async () => {
    vi.useFakeTimers();
    mockedChat.mockImplementation(async (_session, messages) =>
      JSON.stringify(messages).includes('lib/a/bad.ts') ? '{"role": 42}' : validSummary,
    );

    const pending = analyzeRelevantFiles(input([relevance('lib/a/good.ts'), relevance('lib/a/bad.ts')]));
    await vi.runAllTimersAsync();
    const result = await pending;

    expect(result.summaries.map((s) => s.path).sort()).toEqual(['lib/a/bad.ts', 'lib/a/good.ts']);
    expect(result.summaries.find((s) => s.path === 'lib/a/bad.ts')?.depth).toBe('signature');
    expect(events.some((e) => e.type === 'log' && e.level === 'warn' && /Could not summarise lib\/a\/bad\.ts/.test(e.message))).toBe(true);
  });

  it('propagates a non-retryable provider failure and emits no completion stage', async () => {
    mockedChat.mockRejectedValue(new Error('invalid api key'));

    await expect(analyzeRelevantFiles(input([relevance('lib/a/x.ts')]))).rejects.toThrow('invalid api key');

    expect(mockedChat).toHaveBeenCalledTimes(1);
    expect(events.some((event) => event.type === 'stage' && event.status === 'done')).toBe(false);
  });

  it('rejects with AbortError and makes no model call when the signal is already aborted', async () => {
    mockedChat.mockResolvedValue(validSummary);
    const controller = new AbortController();
    controller.abort();

    await expect(
      analyzeRelevantFiles({ ...input([relevance('lib/a/x.ts')]), signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    expect(mockedChat).not.toHaveBeenCalled();
  });
});

describe('quickAnalysisDigest', () => {
  it('builds a structural-only digest with no model calls', () => {
    const relevant = [relevance('lib/a/x.ts'), relevance('lib/b/y.ts')];

    const result = quickAnalysisDigest({
      repoMap: repoMapFor(relevant.map((item) => item.file.path)),
      relevant,
      kind: 'architecture',
      importGraph,
    });

    expect(result.summaries).toEqual([]);
    expect(result.assignments.every((item) => item.depth === 'structural')).toBe(true);
    expect(result.digest.structuralFiles).toBe(2);
    expect(result.digest.bypassedFiles).toBe(2);
    expect(mockedChat).not.toHaveBeenCalled();
  });
});
