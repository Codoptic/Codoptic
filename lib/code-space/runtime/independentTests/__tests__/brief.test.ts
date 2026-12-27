import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { briefText, prepareBrief } from '../brief';
import { lookUpReference, readable } from '../reference';
import { agreePoints } from '../tester';

vi.mock('@/lib/agent/providers', async (importOriginal) => ({ ...(await importOriginal<object>()), chatTurnWithTools: vi.fn() }));
const mocked = vi.mocked(chatTurnWithTools);
const call = (name: string, input: unknown): AssistantTurn => ({ text: '', toolCalls: [{ id: '1', name, input: input as Record<string, unknown> }], stopReason: 'tool_use' });
const session = { id: 'openai', model: 'm', apiKey: '' } as never;
const lookup = (query: string) => ({ subject: 'Zip', query, needed: 'the header' });
const page = (url: string, content: string) => ({ index: 1, title: null, url, published_date: null, page: { final_url: url, title: null, content, truncated: false, source: 'x' } });
const outcome = (results: unknown[]) => ({ results, backend: 'x', notes: [], attempts: [] }) as never;
const LONG = 'The header starts with PK. '.repeat(20);

let root: string;
beforeEach(async () => {
  mocked.mockReset();
  root = await mkdtemp(path.join(process.cwd(), '.tmp-brief-'));
});
afterEach(() => rm(root, { recursive: true, force: true }));

describe('looking up what the work depends on', () => {
  it('searches nothing when the request depends on nothing outside the project', async () => {
    mocked.mockResolvedValue(call('things_to_look_up', { lookups: [] }));
    const search = vi.fn();
    expect(await lookUpReference({ session, request: 'Rename a button', search })).toBe('');
    expect(search).not.toHaveBeenCalled();
  });

  it('keeps the pages word for word, once each, and survives a search that fails', async () => {
    mocked.mockResolvedValue(call('things_to_look_up', { lookups: [lookup('a'), lookup('b'), lookup('c')] }));
    const search = vi.fn(async ({ query }: { query: string }) => {
      if (query === 'c') throw new Error('down');
      return outcome([page('https://x.test/zip', LONG), page('https://x.test/short', 'too short')]);
    });
    const text = await lookUpReference({ session, request: 'Write zip files', search: search as never });
    expect(text.match(/<page /g)).toHaveLength(1);
    expect(text).toContain('The header starts with PK.');
  });

  it('drops pictures and menus, and keeps the words of links', () => {
    expect(readable('![x](u)\n* [Home](h)\n*   [<chord>](c) (Optional)\n*   [<pitch>](p)\nSee [the note](n).')).toBe('*   <chord> (Optional)\n*   <pitch>\nSee the note.');
  });
});

describe('the list the result is checked against', () => {
  const row = (requirement: string) => ({ asked: requirement, requirement, example: 'x', expected: 'y' });
  it('is read again for demands it left out', async () => {
    mocked.mockResolvedValueOnce(call('where_demands_are', { in_comments: false, words: '' })).mockResolvedValueOnce(call('points_to_check', { points: [row('Titles are escaped.')] })).mockResolvedValueOnce(call('points_to_check', { points: [row('Guitar has two staves.')] }));
    expect((await agreePoints({ session, root, request: 'Titles are escaped. Guitar has two staves.', projectFiles: [] })).map((point) => [point.id, point.requirement])).toEqual([['P1', 'Titles are escaped.'], ['P2', 'Guitar has two staves.']]);
  });
});

describe('what a goal starts from', () => {
  const ctx = () => ({ root, runId: 'r', emit: vi.fn() });
  const point = { id: 'P1', requirement: 'Titles are escaped.', example: 'a & b', expected: 'SECRET GUESS' };

  it('gives the agent the points and the pages, but not the expected results, which may be wrong', async () => {
    const brief = await prepareBrief(ctx() as never, { session, prompt: 'x', lookUp: async () => '<page url="u">\nfacts\n</page>', agree: async () => [point] });
    expect(brief?.points).toEqual([point]);
    expect(brief?.text).toContain('P1. Titles are escaped.');
    expect(brief?.text).toContain('facts');
    expect(brief?.text).not.toContain('SECRET GUESS');
  });

  it('stops waiting when the person stops the run, though the model never answers', async () => {
    const stop = new AbortController();
    const waiting = prepareBrief(ctx() as never, { session, prompt: 'x', signal: stop.signal, lookUp: () => new Promise<never>(() => undefined) });
    stop.abort();
    expect(await waiting).toBeNull();
  });

  it('never stops a run: no brief when nothing could be worked out', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(await prepareBrief(ctx() as never, { session, prompt: 'x', lookUp: async () => { throw new Error('down'); } })).toBeNull();
    expect(briefText('', [])).toBe('');
  });
});
