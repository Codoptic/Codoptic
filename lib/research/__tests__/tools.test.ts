import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CodeAgentContext } from '@/lib/code-space/runtime/tools/context';
import { parseSources, runDeepResearchTool, runResearchFollowup, runResearchReport } from '../tools';

let dir: string;
let previous: string | undefined;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'research-tools-'));
  previous = process.env.CODOPTIC_STATE_DIR;
  process.env.CODOPTIC_STATE_DIR = dir;
});

afterEach(async () => {
  if (previous === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previous;
  await rm(dir, { recursive: true, force: true });
});

const ctx = { root: '/nonexistent-project', emitRuntime: async () => undefined } as unknown as CodeAgentContext;

describe('research source list', () => {
  it('uses the web unless only folders are named', () => {
    expect(parseSources(undefined)).toEqual({ web: true, folders: [] });
    expect(parseSources(['web', 'docs/'])).toEqual({ web: true, folders: ['docs'] });
    expect(parseSources(['docs/', './notes'])).toEqual({ web: false, folders: ['docs', 'notes'] });
  });
});

describe('research tools refuse what they cannot do', () => {
  it('deep_research needs the run model and a question', async () => {
    const noModel = await runDeepResearchTool({ id: '1', name: 'deep_research', input: { query: 'x' } }, ctx);
    expect(noModel).toMatchObject({ isError: true });
    expect(noModel.content).toContain('needs the run');
    const noQuery = await runDeepResearchTool({ id: '2', name: 'deep_research', input: {} }, { ...ctx, modelSession: {} } as CodeAgentContext);
    expect(noQuery.content).toContain('requires "query"');
  });

  it('research_followup refuses an unknown or malformed id, and reads nothing', async () => {
    const unknown = await runResearchFollowup({ id: '1', name: 'research_followup', input: { id: 'aaaaaaaaaaaa', question: 'more?' } }, ctx);
    expect(unknown.content).toContain('There is no research report');
    const malformed = await runResearchFollowup({ id: '2', name: 'research_followup', input: { id: '../x', question: 'more?' } }, ctx);
    expect(malformed.isError).toBe(true);
  });

  it('research_report lists nothing when no report is stored, and refuses an unknown id', async () => {
    expect((await runResearchReport({ id: '1', name: 'research_report', input: {} })).content).toBe('No research reports are stored yet.');
    expect((await runResearchReport({ id: '2', name: 'research_report', input: { id: 'bbbbbbbbbbbb' } })).isError).toBe(true);
  });
});

describe('research_report gives a long report in parts', () => {
  it('returns the end of a long report on a later part, with a pointer to the next one', async () => {
    const { saveRecord } = await import('../store');
    const markdown = `# Long\n\n${'Alpha sentence. '.repeat(1000)}THE END OF THE REPORT.`;
    const id = 'cccccccccccc';
    const record = {
      id, question: 'long', title: 'Long', status: 'complete', stage: 'done', createdAt: 1, updatedAt: 1, pid: 0, sources: [], lanes: [],
      findings: [], claims: [], check: null, markdown, markedMarkdown: markdown, timings: {}, outOfScope: [], stopped: false,
    } as unknown as Parameters<typeof saveRecord>[0];
    await saveRecord(record);
    const first = await runResearchReport({ id: '1', name: 'research_report', input: { id } });
    expect(first.content).not.toContain('THE END OF THE REPORT');
    expect(first.content).toMatch(/part=2/);
    const last = await runResearchReport({ id: '2', name: 'research_report', input: { id, part: 2 } });
    expect(last.content).toContain('THE END OF THE REPORT');
  });
});
