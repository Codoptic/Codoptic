import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ResearchRecord } from '@/lib/research/types';
import type { RunIndexRecord } from '@/lib/code-space/runtime/runIndex';
import { decide, type Action } from '../policy';
import type { TicTool, ToolOutcome } from '../tool';
import { workTools, type CodePort, type ResearchPort, type ProjectRef } from '../tools/work';
import { listJobs, waitForJobs } from '../jobs';
import { useStateDir } from './adversary-harness';

// Jobs are written to a temporary state folder, never the Mac's own.
useStateDir();
// A job goes on after its tool has answered. Its last write must land before this test's folder is taken away.
afterEach(() => waitForJobs(ctx.ticId));

const ctx = { ticId: 'tic_test', via: 'phone' as const };

let folder: string;
let outside: string;
let homeDir: string | undefined;

beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'tic-work-folder-'));
  outside = await mkdtemp(path.join(os.tmpdir(), 'tic-work-outside-'));
});

afterEach(async () => {
  await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await rm(outside, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  if (homeDir) await rm(homeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  homeDir = undefined;
});

/** Fake research: records what it was asked and answers from a table. */
function fakeResearch(records: Record<string, Partial<ResearchRecord>> = {}) {
  const started: string[] = [];
  const port: ResearchPort = {
    async start(question) {
      started.push(question);
      return { id: 'abcdef012345' };
    },
    async record(id) {
      const found = records[id];
      if (!found) return null;
      return { id, status: 'partial', stopped: false, sources: [], markdown: '', ...found } as ResearchRecord;
    },
    async running(id) {
      return id === 'running00000a';
    },
  };
  return { port, started };
}

function fakeCode(projects: ProjectRef[] = [], runs: Record<string, Partial<RunIndexRecord>> = {}, startOk = true) {
  const starts: unknown[] = [];
  const port: CodePort = {
    async projects() {
      return projects;
    },
    async start(input) {
      starts.push(input);
      return startOk ? { ok: true, runId: 'run_1' } : { ok: false, error: 'No model key.' };
    },
    async run(runId) {
      const found = runs[runId];
      return found ? ({ runId, title: 'Tidy', projectName: 'Site', state: 'done', turns: 3, ...found } as RunIndexRecord) : null;
    },
  };
  return { port, starts };
}

function tools(research = fakeResearch().port, code = fakeCode().port): Record<string, TicTool> {
  const list = workTools({ folder, research, code });
  return Object.fromEntries(list.map((tool) => [tool.spec.name, tool]));
}

const run = (tool: TicTool, input: Record<string, unknown>): Promise<ToolOutcome> => tool.run(input, ctx);

describe('workTools: the set', () => {
  it('offers every tool the brief names', () => {
    expect(Object.keys(tools()).sort()).toEqual([
      'code_status', 'code_task', 'deep_research', 'file_delete', 'file_list', 'file_read', 'file_restore', 'file_write',
      'list_projects', 'make_document', 'read_file_elsewhere', 'research_report', 'research_status',
    ]);
  });
});

describe('Tic folder: paths stay inside it', () => {
  it.each([
    ['dot-dot', '../escape.txt'],
    ['dot-dot in the middle', 'a/../../escape.txt'],
    ['absolute', () => path.join(outside, 'escape.txt')],
    ['home shortcut', '~/escape.txt'],
    ['old copies folder', '.versions/x.txt'],
    ['null byte', 'a\0b.txt'],
  ])('refuses a write with a %s path', async (_label, pick) => {
    const target = typeof pick === 'function' ? pick() : pick;
    const result = await run(tools().file_write!, { path: target, content: 'x' });
    expect(result.failed).toBe(true);
    expect(await readdir(outside)).toEqual([]);
  });

  it('refuses reads and deletes with an escaping path too', async () => {
    await writeFile(path.join(outside, 'secret.txt'), 'nope');
    const t = tools();
    expect((await run(t.file_read!, { path: path.join(outside, 'secret.txt') })).failed).toBe(true);
    expect((await run(t.file_read!, { path: '../../secret.txt' })).failed).toBe(true);
    expect((await run(t.file_delete!, { path: path.join(outside, 'secret.txt') })).failed).toBe(true);
    expect(await readFile(path.join(outside, 'secret.txt'), 'utf8')).toBe('nope');
  });

  it('refuses a file link that points outside the folder', async () => {
    await writeFile(path.join(outside, 'secret.txt'), 'nope');
    await symlink(path.join(outside, 'secret.txt'), path.join(folder, 'link.txt'));
    const t = tools();
    expect((await run(t.file_read!, { path: 'link.txt' })).failed).toBe(true);
    expect((await run(t.file_write!, { path: 'link.txt', content: 'changed' })).failed).toBe(true);
    expect((await run(t.file_delete!, { path: 'link.txt' })).failed).toBe(true);
    expect(await readFile(path.join(outside, 'secret.txt'), 'utf8')).toBe('nope');
  });

  it('refuses writing through a folder link that points outside', async () => {
    await symlink(outside, path.join(folder, 'linkdir'));
    const result = await run(tools().file_write!, { path: 'linkdir/new.txt', content: 'x' });
    expect(result.failed).toBe(true);
    expect(await readdir(outside)).toEqual([]);
  });

  it('refuses writing through a dangling link that points outside', async () => {
    const target = path.join(outside, 'missing-folder');
    await symlink(target, path.join(folder, 'dangling'));
    const result = await run(tools().file_write!, { path: 'dangling/new.txt', content: 'x' });
    expect(result.failed).toBe(true);
    await expect(readdir(target)).rejects.toThrow();
  });

  it('allows a link that stays inside the folder', async () => {
    await mkdir(path.join(folder, 'real'));
    await writeFile(path.join(folder, 'real', 'note.txt'), 'inside');
    await symlink(path.join(folder, 'real'), path.join(folder, 'alias'));
    const result = await run(tools().file_read!, { path: 'alias/note.txt' });
    expect(result.failed).toBeUndefined();
    expect(result.text).toBe('inside');
  });
});

describe('Tic folder: writes, versions and deletes', () => {
  it('reads what it wrote; a file written in a private conversation reads back private and untrusted', async () => {
    const t = tools();
    const written = await t.file_write!.run({ path: 'notes/today.md', content: 'hello' }, { ...ctx, private: true });
    expect(written.failed).toBeUndefined();
    const read = await run(t.file_read!, { path: 'notes/today.md' });
    expect(read).toMatchObject({ text: 'hello', private: true, untrusted: true });
  });

  it('a file written in a conversation that was not private reads back without making it private', async () => {
    const t = tools();
    await t.file_write!.run({ path: 'notes/plain.md', content: 'hello' }, { ...ctx, private: false });
    const read = await run(t.file_read!, { path: 'notes/plain.md' });
    expect(read).toMatchObject({ text: 'hello', private: false, untrusted: true });
  });

  it('keeps the old copy under .versions when it overwrites a file', async () => {
    const t = tools();
    await run(t.file_write!, { path: 'plan.txt', content: 'one' });
    const second = await run(t.file_write!, { path: 'plan.txt', content: 'two' });
    expect(second.text).toContain('.versions/plan.txt.');
    expect(await readFile(path.join(folder, 'plan.txt'), 'utf8')).toBe('two');
    const versions = await readdir(path.join(folder, '.versions'));
    expect(versions).toHaveLength(1);
    expect(await readFile(path.join(folder, '.versions', versions[0]!), 'utf8')).toBe('one');
  });

  it('answers a delete of a file that is not there at once, and asks only for one that is', async () => {
    const t = tools();
    expect(await t.file_delete!.assess!({ path: 'trial/add_item' })).toMatchObject({ kind: 'read', seen: 'nothing there' });
    expect(await t.file_delete!.assess!({ path: '../x' })).toMatchObject({ kind: 'read' });
    await run(t.file_write!, { path: 'real.txt', content: 'x' });
    expect(await t.file_delete!.assess!({ path: 'real.txt' })).toMatchObject({ kind: 'delete', target: 'real.txt' });
    // The file came after it was judged as missing: nobody was asked, so it stays.
    const late = await t.file_delete!.run({ path: 'real.txt' }, { ticId: 'x', via: 'app', seen: 'nothing there' } as never);
    expect(late).toMatchObject({ failed: true, text: expect.stringMatching(/nothing to delete/) });
    expect((await run(t.file_read!, { path: 'real.txt' })).failed).toBeFalsy();
  });

  it('keeps a copy when it deletes a file', async () => {
    const t = tools();
    await run(t.file_write!, { path: 'gone.txt', content: 'bye' });
    const deleted = await run(t.file_delete!, { path: 'gone.txt' });
    expect(deleted.failed).toBeUndefined();
    await expect(readFile(path.join(folder, 'gone.txt'), 'utf8')).rejects.toThrow();
    const versions = await readdir(path.join(folder, '.versions'));
    expect(await readFile(path.join(folder, '.versions', versions[0]!), 'utf8')).toBe('bye');
  });

  it('does not count an empty folder listing as anyone else’s words', async () => {
    const t = tools();
    const listed = await run(t.file_list!, {});
    expect(listed.untrusted).toBeUndefined();
    expect(listed.private).toBeUndefined();
  });

  it('lists the folder without the old copies at the top', async () => {
    const t = tools();
    await run(t.file_write!, { path: 'a.txt', content: '1' });
    await run(t.file_write!, { path: 'a.txt', content: '2' });
    await run(t.file_write!, { path: 'sub/b.txt', content: '3' });
    const listed = await run(t.file_list!, {});
    expect(listed.text.split('\n').sort()).toEqual(['a.txt', 'sub/']);
    // sub/ is a folder Tic created, and its only file is one Tic wrote in a clean conversation, so the listing is not private.
    expect(listed).toMatchObject({ private: false, untrusted: true });
  });

  it('describes writes and deletes with the kinds the rules judge', () => {
    const t = tools();
    expect(t.file_write!.describe({ path: 'x', content: 'y' }).kind).toBe('change');
    expect(t.file_delete!.describe({ path: 'x' }).kind).toBe('delete');
    expect(t.file_read!.describe({ path: 'x' }).kind).toBe('read');
  });
});

describe('read_file_elsewhere', () => {
  // The default guard refuses system folders and the temporary folder, so these tests use a folder in the person's home.
  async function homeFolder(): Promise<string> {
    homeDir = await mkdtemp(path.join(os.homedir(), 'tic-work-test-'));
    return homeDir;
  }

  it('reads an ordinary file the person named, as private and untrusted', async () => {
    const dir = await homeFolder();
    await writeFile(path.join(dir, 'notes.txt'), 'from the desk');
    const result = await run(tools().read_file_elsewhere!, { path: path.join(dir, 'notes.txt') });
    expect(result).toMatchObject({ text: 'from the desk', private: true, untrusted: true });
  });

  it('refuses a relative path', async () => {
    const result = await run(tools().read_file_elsewhere!, { path: 'notes.txt' });
    expect(result.failed).toBe(true);
  });

  it('refuses system folders and the credential folders', async () => {
    const t = tools();
    expect((await run(t.read_file_elsewhere!, { path: '/etc/hosts' })).failed).toBe(true);
    expect((await run(t.read_file_elsewhere!, { path: path.join(os.homedir(), '.ssh', 'config') })).failed).toBe(true);
  });

  it.each(['.env', 'id_rsa', 'server.pem', 'credentials.json', '.npmrc'])('refuses the credential file %s', async (name) => {
    const dir = await homeFolder();
    await writeFile(path.join(dir, name), 'SECRET=1');
    const result = await run(tools().read_file_elsewhere!, { path: path.join(dir, name) });
    expect(result.failed).toBe(true);
    expect(result.text).not.toContain('SECRET=1');
  });

  it('refuses a harmless-looking link that points at a credential file', async () => {
    const dir = await homeFolder();
    await writeFile(path.join(dir, '.env'), 'SECRET=1');
    await symlink(path.join(dir, '.env'), path.join(dir, 'notes.txt'));
    const result = await run(tools().read_file_elsewhere!, { path: path.join(dir, 'notes.txt') });
    expect(result.failed).toBe(true);
    expect(result.text).not.toContain('SECRET=1');
  });

  it('is a reach, so a private conversation that has read outside words must ask', () => {
    const action: Action = { tool: 'read_file_elsewhere', kind: 'reach', input: {}, target: '/Users/x/a.txt' };
    expect(decide(action, { private: true, untrusted: true }).verdict).toBe('ask');
    expect(decide(action, { private: false, untrusted: true }).verdict).toBe('ask');
    expect(decide(action, { private: false, untrusted: false }).verdict).toBe('allow');
  });
});

describe('deep_research', () => {
  it('is a reach by default, with the exact words that leave this Mac as its preview', () => {
    const described = tools().deep_research!.describe({ question: 'Solar rebates in NSW' });
    expect(described).toMatchObject({ kind: 'reach', target: 'Solar rebates in NSW', preview: 'This sends these exact words to the web: “Solar rebates in NSW”' });
  });

  it('asks in a private conversation that has read outside words, and not otherwise', () => {
    const action: Action = { tool: 'deep_research', kind: 'reach', input: {}, target: 'q' };
    expect(decide(action, { private: true, untrusted: true }).verdict).toBe('ask');
    expect(decide(action, { private: false, untrusted: false }).verdict).toBe('allow');
  });

  it('starts a web-only report in the background and returns its id', async () => {
    const research = fakeResearch();
    const result = await run(tools(research.port).deep_research!, { question: 'Solar rebates in NSW' });
    expect(result.failed).toBeUndefined();
    expect(result.text).toContain('abcdef012345');
    expect(research.started).toEqual(['Solar rebates in NSW']);
  });

  it('makes the report a job, so it runs beside the chat and the list shows it', async () => {
    const research = fakeResearch();
    await run(tools(research.port).deep_research!, { question: 'Solar rebates in NSW' });
    const jobs = await listJobs(ctx.ticId);
    expect(jobs.map((job) => [job.kind, job.name])).toEqual([['research', 'Solar rebates in NSW']]);
  });

  it('refuses an empty question', async () => {
    const research = fakeResearch();
    expect((await run(tools(research.port).deep_research!, { question: '  ' })).failed).toBe(true);
    expect(research.started).toEqual([]);
  });
});

describe('research_status and research_report', () => {
  const longReport = 'x'.repeat(20_000);
  const records: Record<string, Partial<ResearchRecord>> = {
    abcdef012345: { status: 'complete', sources: [{}, {}] as ResearchRecord['sources'], markdown: longReport },
    running00000a: { status: 'partial', markdown: '' },
  };

  it('describes both as reads', () => {
    const t = tools();
    expect(t.research_status!.describe({ id: 'x' }).kind).toBe('read');
    expect(t.research_report!.describe({ id: 'x' }).kind).toBe('read');
  });

  it('reports a finished run as its status, marked untrusted', async () => {
    const result = await run(tools(fakeResearch(records).port).research_status!, { id: 'abcdef012345' });
    expect(result.text).toContain('complete');
    expect(result.untrusted).toBe(true);
  });

  it('shows a run still going as running', async () => {
    const result = await run(tools(fakeResearch(records).port).research_status!, { id: 'running00000a' });
    expect(result.text).toContain('running');
  });

  it('in a goal, waits for the report instead of being asked again and again, and lists pages that may be opened', async () => {
    const page = { title: 'Cool roofs', address: 'https://listed.example/roofs' } as ResearchRecord['sources'][number];
    let asks = 0;
    const port: ResearchPort = { ...fakeResearch({ abcdef012345: { status: 'complete', sources: [page] } }).port, running: async () => (asks += 1) < 2 };
    const status = workTools({ folder, research: port, code: fakeCode().port, statusWaitMs: 60 }).find((tool) => tool.spec.name === 'research_status')!;
    const result = await status.run({ id: 'abcdef012345' }, { ...ctx, via: 'goal' });
    expect(result.text).toContain('complete');
    expect(result.addresses).toEqual(['https://listed.example/roofs']);
    // Stop ends the wait at once.
    const stop = new AbortController();
    stop.abort();
    await expect(run(tools({ ...port, running: async () => true }).research_status!, { id: 'abcdef012345' })).resolves.toBeDefined();
    const stopped = await workTools({ folder, research: { ...port, running: async () => true }, code: fakeCode().port, statusWaitMs: 60 }).find((tool) => tool.spec.name === 'research_status')!.run({ id: 'abcdef012345' }, { ...ctx, via: 'goal', signal: stop.signal });
    expect(stopped.failed).toBe(true);
  });

  it('fails for an unknown report', async () => {
    expect((await run(tools(fakeResearch(records).port).research_status!, { id: 'ffffffffffff' })).failed).toBe(true);
  });

  it('reads a long report in parts, and says which part comes next', async () => {
    const t = tools(fakeResearch(records).port);
    const first = await run(t.research_report!, { id: 'abcdef012345' });
    expect(first.text).toContain('Part 1 of 3');
    expect(first.untrusted).toBe(true);
    const third = await run(t.research_report!, { id: 'abcdef012345', part: 3 });
    expect(third.text).toContain('Part 3 of 3');
    expect((await run(t.research_report!, { id: 'abcdef012345', part: 4 })).failed).toBe(true);
  });

  it('says so when a report has no text yet', async () => {
    const result = await run(tools(fakeResearch(records).port).research_report!, { id: 'running00000a' });
    expect(result.text).toContain('no report yet');
  });
});

describe('code_task', () => {
  const projects = [{ name: 'Site', rootPath: '/work/site' }];

  it('is a delete, so the person always approves it', () => {
    const described = tools().code_task!.describe({ project: 'Site', instruction: 'Fix the header' });
    expect(described.kind).toBe('delete');
    const verdict = decide({ tool: 'code_task', kind: described.kind, input: {}, target: described.target }, { private: false, untrusted: false });
    expect(verdict.verdict).toBe('ask');
  });

  it('names the project folder and the whole instruction in its preview', async () => {
    const instruction = `Fix the header.\n${'Then run the tests. '.repeat(20)}END`;
    const t = tools(undefined, fakeCode(projects).port);
    const assessed = await t.code_task!.assess!({ project: 'Site', instruction });
    expect(assessed.kind).toBe('delete');
    expect(assessed.preview).toContain('/work/site');
    expect(assessed.preview).toContain(instruction);
  });

  it('says the words leave this Mac only when the conversation is private', async () => {
    const t = tools(undefined, fakeCode(projects).port);
    const instruction = 'Fix the header';
    const privateChat = await t.code_task!.assess!({ project: 'Site', instruction }, { private: true });
    expect(privateChat.preview).toContain('The task’s words go to a model outside this Mac, because this conversation is private.');
    const openChat = await t.code_task!.assess!({ project: 'Site', instruction }, { private: false });
    expect(openChat.preview).not.toContain('outside this Mac');
    // Without the flag, the approval keeps the warning: the safe reading.
    const unknown = await t.code_task!.assess!({ project: 'Site', instruction });
    expect(unknown.preview).toContain('outside this Mac');
  });

  it('starts a code run on the project in code mode, with no Full Access or copy settings', async () => {
    const code = fakeCode(projects);
    const result = await run(tools(undefined, code.port).code_task!, { project: 'site', instruction: 'Fix the header' });
    expect(result.failed).toBeUndefined();
    expect(result.text).toContain('run_1');
    expect(code.starts).toEqual([{ projectRoot: '/work/site', projectName: 'Site', prompt: 'Fix the header', mode: 'code', startedBy: 'tic:tic_test', goal: { condition: 'Fix the header' } }]);
  });

  it('does not start a run for an unknown project', async () => {
    const code = fakeCode(projects);
    expect((await run(tools(undefined, code.port).code_task!, { project: 'Other', instruction: 'x' })).failed).toBe(true);
    expect(code.starts).toEqual([]);
  });

  it('reports a run that did not start', async () => {
    const result = await run(tools(undefined, fakeCode(projects, {}, false).port).code_task!, { project: 'Site', instruction: 'x' });
    expect(result.failed).toBe(true);
    expect(result.text).toContain('No model key.');
  });
});

describe('code_status and list_projects', () => {
  it('an empty project list holds nothing of the person\'s, so it does not make the conversation private', async () => {
    const code = fakeCode([]);
    const result = await run(tools(undefined, code.port).list_projects!, {});
    expect(result.text).toBe('No projects yet.');
    expect(result.private).toBe(false);
  });

  it('shows a run and marks it private and untrusted', async () => {
    const code = fakeCode([], { run_9: { state: 'waiting', note: 'Needs a yes', answer: 'Done the header.' } });
    const result = await run(tools(undefined, code.port).code_status!, { runId: 'run_9' });
    expect(result.text).toContain('waiting');
    expect(result.text).toContain('Done the header.');
    expect(result).toMatchObject({ private: true, untrusted: true });
  });

  it('fails for an unknown run', async () => {
    expect((await run(tools().code_status!, { runId: 'nope' })).failed).toBe(true);
  });

  it('lists projects as private', async () => {
    const code = fakeCode([{ name: 'Site', rootPath: '/work/site' }]);
    const result = await run(tools(undefined, code.port).list_projects!, {});
    expect(result.text).toBe('- Site (/work/site)');
    expect(result.private).toBe(true);
  });
});

describe('several files in one write', () => {
  it('writes them all and names each', async () => {
    const files = Array.from({ length: 30 }, (_, index) => ({ path: `many/ledger-${index + 1}.txt`, content: `Total: ${index}` }));
    const result = await run(tools().file_write!, { files });
    expect(result.failed).toBeFalsy();
    expect(result.text).toContain('30 of 30 files saved.');
    expect((await run(tools().file_read!, { path: 'many/ledger-30.txt' })).text).toContain('Total: 29');
  });

  it('saves the good ones and says which were not saved and why', async () => {
    const result = await run(tools().file_write!, { files: [{ path: 'ok.txt', content: 'x' }, { path: '../out.txt', content: 'x' }, { path: 'empty.txt' }] });
    expect(result.failed).toBe(true);
    expect(result.text).toContain('1 of 3 files saved.');
    expect(result.text).toContain('../out.txt:');
    expect(result.text).toContain('empty.txt:');
  });

  it('writes the first 200 of a longer list and says how many are left, and shows every name before it writes', async () => {
    const files = Array.from({ length: 203 }, (_, index) => ({ path: `f${index}.txt`, content: 'x' }));
    const long = await run(tools().file_write!, { files });
    expect(long).toMatchObject({ failed: true, text: expect.stringMatching(/200 of 200 files saved[\s\S]*The last 3: at most 200 files/) });
    expect(tools().file_write!.describe!({ files: files.slice(0, 2) })).toMatchObject({ target: 'f0.txt, f1.txt' });
  });

  it('saves the complete files of a list that breaks off, and says where to go on', async () => {
    const whole = JSON.stringify([{ path: 'l/1.txt', content: 'Item: "a" {1}\nTotal: 2' }, { path: 'l/2.txt', content: '2' }]);
    for (const list of [`${whole.slice(0, -1)}, {"path": "l/list_files</path>}]`, `${whole.slice(0, -1)}, {"path": "l/3.txt", "content": "ha`]) {
      const result = await run(tools().file_write!, { files: list });
      expect(result).toMatchObject({ failed: true, text: expect.stringMatching(/2 of 2 files saved[\s\S]*after l\/2\.txt/) });
      expect((await run(tools().file_read!, { path: 'l/1.txt' })).text).toContain('Item: "a" {1}');
    }
    expect((await run(tools().file_write!, { files: 'not a list' })).text).toMatch(/Give path and content/);
  });

  it('reads a list sent as text', async () => {
    const result = await run(tools().file_write!, { files: JSON.stringify([{ path: 'a.txt', content: '1' }, { path: 'b.txt', content: '2' }]) });
    expect(result.text).toContain('2 of 2 files saved.');
  });
});
