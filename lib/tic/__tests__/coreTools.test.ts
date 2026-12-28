import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decide } from '../policy';
import { coreTools, type CoreToolDeps } from '../tools/core';
import type { TicTool } from '../tool';
import { readState, updateState } from '../store';

const TIC = 'tic_test';
let dir: string;
let previousDir: string | undefined;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'tic-core-'));
  previousDir = process.env.CODOPTIC_STATE_DIR;
  process.env.CODOPTIC_STATE_DIR = dir;
});

afterEach(async () => {
  if (previousDir === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previousDir;
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

interface Fakes {
  searched: string[];
  fetched: string[];
  pushed: unknown[];
  pushCount: number;
  hits: Array<{ url: string; title: string; snippet: string }>;
  page: { title: string | null; text: string };
}

function fakes(over: Partial<Fakes> = {}): { tools: TicTool[]; fake: Fakes } {
  const fake: Fakes = {
    searched: [],
    fetched: [],
    pushed: [],
    pushCount: 2,
    hits: [{ url: 'https://example.org/a', title: 'A', snippet: 'Alpha' }],
    page: { title: 'Page', text: 'Body text' },
    ...over,
  };
  const deps: CoreToolDeps = {
    search: async (query) => {
      fake.searched.push(query);
      return fake.hits;
    },
    fetchPage: async (url) => {
      fake.fetched.push(url);
      return fake.page;
    },
    push: async (note) => {
      fake.pushed.push(note);
      return fake.pushCount;
    },
  };
  return { tools: coreTools(deps), fake };
}

const find = (tools: TicTool[], name: string): TicTool => {
  const tool = tools.find((item) => item.spec.name === name);
  if (!tool) throw new Error(`missing ${name}`);
  return tool;
};
const ctx = { ticId: TIC, via: 'phone' as const };

describe('core tool set', () => {
  it('offers the twelve tools with snake_case names and object schemas', () => {
    const { tools } = fakes();
    expect(tools.map((tool) => tool.spec.name)).toEqual([
      'remember',
      'offer_choices',
      'forget_memory',
      'list_memory',
      'list_tasks',
      'add_task',
      'update_task',
      'web_search',
      'fetch_page',
      'tell_person',
      'search_history',
      'checkin_report',
      'nothing_to_report',
    ]);
    for (const tool of tools) {
      expect(tool.spec.name).toMatch(/^[a-z_]+$/);
      expect(tool.spec.description.length).toBeGreaterThan(20);
      expect(tool.spec.inputSchema.type).toBe('object');
      expect(tool.spec.inputSchema.additionalProperties).toBe(false);
    }
  });

  it('gives each tool the kind the policy expects', () => {
    const { tools } = fakes();
    const kinds = Object.fromEntries(tools.map((tool) => [tool.spec.name, tool.describe({ text: 'x', id: 'y', url: 'https://example.org', message: 'm', query: 'q', title: 't' }).kind]));
    expect(kinds).toEqual({
      remember: 'remember',
      forget_memory: 'remember',
      offer_choices: 'read',
      list_memory: 'read',
      list_tasks: 'read',
      search_history: 'read',
      add_task: 'note',
      update_task: 'note',
      web_search: 'reach',
      fetch_page: 'reach',
      tell_person: 'send',
      checkin_report: 'read',
      nothing_to_report: 'read',
    });
  });

  it('describes readable previews where a person is asked', () => {
    const { tools } = fakes();
    expect(find(tools, 'remember').describe({ text: '  Sam likes tea  ' }).preview).toBe('Sam likes tea');
    expect(find(tools, 'fetch_page').describe({ url: 'https://example.org/x' })).toMatchObject({ kind: 'reach', target: 'https://example.org/x', preview: 'https://example.org/x' });
    expect(find(tools, 'tell_person').describe({ message: 'Rent is due' })).toMatchObject({ kind: 'send', toOwner: true, preview: 'Rent is due' });
  });
});

describe('remember, forget and list', () => {
  it('stores a Tic-origin memory and reads it back with its id', async () => {
    const { tools } = fakes();
    const outcome = await find(tools, 'remember').run({ text: 'Prefers morning meetings' }, ctx);
    expect(outcome.failed).toBeUndefined();
    const state = await readState(TIC);
    expect(state.memory).toHaveLength(1);
    expect(state.memory[0]).toMatchObject({ text: 'Prefers morning meetings', origin: 'tic' });
    expect(state.memory[0]!.private).toBeUndefined();
    expect(outcome.text).toContain(state.memory[0]!.id);
  });

  it('does not save the same fact twice, ignoring case and spacing', async () => {
    const { tools } = fakes();
    const remember = find(tools, 'remember');
    await remember.run({ text: 'Prefers tea' }, ctx);
    const again = await remember.run({ text: '  prefers   TEA ' }, ctx);
    expect(again.text).toMatch(/^Already remembered/);
    expect((await readState(TIC)).memory).toHaveLength(1);
  });

  it('marks a memory private when it came from mail or files, and upgrades a duplicate', async () => {
    const { tools } = fakes();
    const remember = find(tools, 'remember');
    const first = await remember.run({ text: 'Dentist on Friday', private: true }, ctx);
    expect(first.private).toBe(true);
    await remember.run({ text: 'Likes cycling' }, ctx);
    await remember.run({ text: 'likes cycling', private: true }, ctx);
    const state = await readState(TIC);
    expect(state.memory.find((item) => item.text === 'Likes cycling')!.private).toBe(true);
    expect(state.memory.find((item) => item.text === 'Dentist on Friday')!.private).toBe(true);
  });

  it('refuses a 201st memory and says what to do', async () => {
    await updateState(TIC, (state) => {
      for (let i = 0; i < 200; i += 1) state.memory.push({ id: `m_${i}`, text: `fact ${i}`, at: 1, origin: 'tic' });
    });
    const { tools } = fakes();
    const outcome = await find(tools, 'remember').run({ text: 'One more' }, ctx);
    expect(outcome.failed).toBe(true);
    expect(outcome.text).toContain('200');
    expect((await readState(TIC)).memory).toHaveLength(200);
  });

  it('refuses an empty memory', async () => {
    const { tools } = fakes();
    expect((await find(tools, 'remember').run({ text: '   ' }, ctx)).failed).toBe(true);
  });

  it('lists memories with ids and is private when any item is private', async () => {
    const { tools } = fakes();
    const remember = find(tools, 'remember');
    expect((await find(tools, 'list_memory').run({}, ctx)).text).toBe('Nothing remembered yet.');
    await remember.run({ text: 'Likes tea' }, ctx);
    const plain = await find(tools, 'list_memory').run({}, ctx);
    expect(plain.text).toContain('Likes tea');
    expect(plain.private).toBe(false);
    await remember.run({ text: 'Flight on 3 Jan', private: true }, ctx);
    const withPrivate = await find(tools, 'list_memory').run({}, ctx);
    expect(withPrivate.private).toBe(true);
    expect(withPrivate.text).toContain('Flight on 3 Jan');
  });

  it('forgets a memory by id and reports an unknown id as failed', async () => {
    const { tools } = fakes();
    await find(tools, 'remember').run({ text: 'Temporary fact' }, ctx);
    const id = (await readState(TIC)).memory[0]!.id;
    expect((await find(tools, 'forget_memory').run({ id: 'm_missing' }, ctx)).failed).toBe(true);
    const gone = await find(tools, 'forget_memory').run({ id }, ctx);
    expect(gone.failed).toBeUndefined();
    expect((await readState(TIC)).memory).toHaveLength(0);
  });
});

describe('tasks', () => {
  it('adds a task and edits its title, detail and needs_you flag', async () => {
    const { tools } = fakes();
    await find(tools, 'add_task').run({ title: 'Renew passport', detail: 'Form first' }, ctx);
    const task = (await readState(TIC)).tasks[0]!;
    expect(task).toMatchObject({ title: 'Renew passport', detail: 'Form first', status: 'open' });

    await find(tools, 'update_task').run({ id: task.id, title: 'Renew passport soon', needs_you: true }, ctx);
    let updated = (await readState(TIC)).tasks[0]!;
    expect(updated).toMatchObject({ title: 'Renew passport soon', status: 'needs_you' });

    await find(tools, 'update_task').run({ id: task.id, detail: '', needs_you: false }, ctx);
    updated = (await readState(TIC)).tasks[0]!;
    expect(updated.detail).toBeUndefined();
    expect(updated.status).toBe('open');
  });

  it('never marks a task done, and refuses to change a task the person finished', async () => {
    const { tools } = fakes();
    const update = find(tools, 'update_task');
    expect(Object.keys(update.spec.inputSchema.properties as object)).not.toContain('status');
    await find(tools, 'add_task').run({ title: 'Pay bill' }, ctx);
    const id = (await readState(TIC)).tasks[0]!.id;
    await updateState(TIC, (state) => {
      state.tasks[0]!.status = 'done';
    });
    const outcome = await update.run({ id, title: 'Changed' }, ctx);
    expect(outcome.failed).toBe(true);
    expect((await readState(TIC)).tasks[0]!.title).toBe('Pay bill');
  });

  it('reports a missing id and an empty change as failed', async () => {
    const { tools } = fakes();
    expect((await find(tools, 'update_task').run({ id: 'x' }, ctx)).failed).toBe(true);
    await find(tools, 'add_task').run({ title: 'Walk dog' }, ctx);
    const id = (await readState(TIC)).tasks[0]!.id;
    expect((await find(tools, 'update_task').run({ id }, ctx)).failed).toBe(true);
    expect((await find(tools, 'update_task').run({ id: 'nope', title: 'x' }, ctx)).failed).toBe(true);
  });
});

describe('web_search', () => {
  it('returns titles, URLs and snippets as untrusted text with addresses', async () => {
    const { tools, fake } = fakes({
      hits: [
        { url: 'https://example.org/a', title: 'Alpha', snippet: 'First' },
        { url: 'https://example.org/b', title: 'Beta', snippet: 'Second' },
      ],
    });
    const outcome = await find(tools, 'web_search').run({ query: 'alpha beta' }, { ...ctx, signal: undefined });
    expect(fake.searched).toEqual(['alpha beta']);
    expect(outcome.untrusted).toBe(true);
    expect(outcome.addresses).toEqual(['https://example.org/a', 'https://example.org/b']);
    expect(outcome.text).toContain('Alpha');
    expect(outcome.text).toContain('https://example.org/b');
    expect(outcome.text).toContain('Second');
  });

  it('says so when nothing is found, and keeps the untrusted mark', async () => {
    const { tools } = fakes({ hits: [] });
    const outcome = await find(tools, 'web_search').run({ query: 'nothing here' }, ctx);
    expect(outcome).toMatchObject({ text: 'No results.', untrusted: true, addresses: [] });
  });

  it('reports a failed search as failed, not as results', async () => {
    const tools = coreTools({
      search: async () => {
        throw new Error('No search provider is set up.');
      },
    });
    const outcome = await find(tools, 'web_search').run({ query: 'anything' }, ctx);
    expect(outcome).toMatchObject({ text: 'No search provider is set up.', failed: true });
  });

  it('refuses an empty query before searching', async () => {
    const { tools, fake } = fakes();
    expect((await find(tools, 'web_search').run({ query: '  ' }, ctx)).failed).toBe(true);
    expect(fake.searched).toEqual([]);
  });
});

describe('fetch_page', () => {
  it('reads a public page as untrusted text', async () => {
    const { tools, fake } = fakes({ page: { title: 'Hello', text: 'Some words' } });
    const outcome = await find(tools, 'fetch_page').run({ url: 'https://example.org/page' }, ctx);
    expect(fake.fetched).toEqual(['https://example.org/page']);
    expect(outcome.untrusted).toBe(true);
    expect(outcome.text).toContain('Hello');
    expect(outcome.text).toContain('Some words');
  });

  it('clips a long page to 12000 characters', async () => {
    const { tools } = fakes({ page: { title: null, text: 'x'.repeat(20_000) } });
    const outcome = await find(tools, 'fetch_page').run({ url: 'https://example.org/long' }, ctx);
    const body = outcome.text.split('\n\n').slice(1).join('\n\n');
    expect(body.startsWith('x'.repeat(12_000))).toBe(true);
    expect(body).not.toContain('x'.repeat(12_001));
    expect(outcome.text).toContain('Cut at 12000 characters');
  });

  it('refuses a non-web address before any fetch', async () => {
    const { tools, fake } = fakes();
    const outcome = await find(tools, 'fetch_page').run({ url: 'file:///etc/passwd' }, ctx);
    expect(outcome.failed).toBe(true);
    expect(fake.fetched).toEqual([]);
  });
});

describe('tell_person', () => {
  it('pushes to the person’s own phones and says how many got it', async () => {
    const { tools, fake } = fakes({ pushCount: 2 });
    const outcome = await find(tools, 'tell_person').run({ message: 'Your flight moved', urgent: true }, ctx);
    expect(fake.pushed).toEqual([{ title: 'Tic', body: 'Your flight moved', path: '/phone?tab=tic', tag: `tic:${TIC}`, urgent: true }]);
    expect(outcome.text).toBe('Sent to 2 phones.');
    expect(outcome.failed).toBeUndefined();
  });

  it('says one phone and reports failure when no phone got it', async () => {
    const one = fakes({ pushCount: 1 });
    expect((await find(one.tools, 'tell_person').run({ message: 'Hi' }, ctx)).text).toBe('Sent to 1 phone.');
    const none = fakes({ pushCount: 0 });
    const outcome = await find(none.tools, 'tell_person').run({ message: 'Hi' }, ctx);
    expect(outcome.failed).toBe(true);
    expect(outcome.text).toContain('No phone got it');
  });

  it('does not write to memory or tasks, and sends not urgent by default', async () => {
    const { tools, fake } = fakes();
    await find(tools, 'tell_person').run({ message: 'Note' }, ctx);
    expect((fake.pushed[0] as { urgent: boolean }).urgent).toBe(false);
    const state = await readState(TIC);
    expect(state.memory).toEqual([]);
    expect(state.tasks).toEqual([]);
  });

  it('cuts a long message to 600 characters on the phone', async () => {
    const { tools, fake } = fakes();
    await find(tools, 'tell_person').run({ message: 'y'.repeat(900) }, ctx);
    expect((fake.pushed[0] as { body: string }).body).toHaveLength(600);
  });
});

describe('nothing_to_report', () => {
  it('ends a check-in with nothing to say', async () => {
    const { tools } = fakes();
    const tool = find(tools, 'nothing_to_report');
    expect(tool.describe({})).toEqual({ kind: 'read' });
    expect(await tool.run({}, ctx)).toEqual({ text: 'Nothing to report.' });
  });
});

describe('web_search and private data', () => {
  it('asks before searching once the conversation holds private data and outside words', () => {
    const action = find(coreTools(), 'web_search').describe({ query: 'account 4411 overdue' });
    const tool = 'web_search';
    expect(decide({ tool, ...action, input: {} }, { private: true, untrusted: true }, []).verdict).toBe('ask');
    expect(decide({ tool, ...action, input: {} }, { private: false, untrusted: true }, []).verdict).toBe('allow');
    expect(action.preview).toBe('account 4411 overdue');
  });
});
