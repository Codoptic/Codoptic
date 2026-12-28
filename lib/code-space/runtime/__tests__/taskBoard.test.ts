import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@/lib/agent/providers';
import { appendJobOutput, completeJob, jobControllers, resetBackgroundJobs, startBackgroundJob } from '../backgroundJobs';
import { beginHelperWork, forgetHelperWorkMemory, helperSteps, noteHelperDraft, readHelperWork } from '../helperWork';
import { registerRunAbort, clearRunAbort } from '../runAbortRegistry';
import { withoutEndMark, withoutEndMarkIn } from '../tools/editTools';
import { leavesProcessBehind, withoutTrailingAmpersand } from '../tools/terminalTools';
import { listTasks, readTask, stopTasks } from '../taskBoard';

let RUN = 'run:0:abc';
let count = 0;
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'codoptic-tasks-'));
  vi.stubEnv('CODOPTIC_STATE_DIR', dir);
  vi.stubEnv('CODE_SPACE_EVENT_STORE_DIR', path.join(dir, 'events'));
  RUN = `run:${(count += 1)}:abc`;
  registerRunAbort(RUN);
});
afterEach(async () => {
  clearRunAbort(RUN);
  resetBackgroundJobs();
  jobControllers.clear();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

const thread: ChatMessage[] = [
  { role: 'user', content: 'Check the links.' },
  { role: 'assistant', content: 'Reading the README first.', toolCalls: [{ id: '1', name: 'read_file', input: { path: 'README.md' } }] },
  { role: 'tool', content: '', toolResults: [{ toolCallId: '1', content: 'No such file', isError: true }] },
];

describe('the tasks of a conversation', () => {
  it('lists a helper the agent waits for and a command left running, and opens each', async () => {
    const helper = beginHelperWork({ runId: RUN, id: 'h1', role: 'explorer', task: 'Check the links.\nAll of them.', read: () => thread });
    const job = startBackgroundJob('npm run dev', undefined, RUN);
    jobControllers.set(job.jobId, { runId: RUN, controller: new AbortController() });
    appendJobOutput(job.jobId, 'ready on 3000\n');
    const { running } = await listTasks('s', RUN);
    expect(running.map((task) => [task.kind, task.title, task.canStop])).toEqual([['helper', 'Check the links.', true], ['command', 'npm run dev', true]]);
    expect((await readTask('s', RUN, running[0]!.id))?.steps).toEqual([{ kind: 'said', text: 'Reading the README first.' }, { kind: 'did', text: 'Read README.md', detail: 'No such file', failed: true }]);
    expect((await readTask('s', RUN, running[1]!.id))?.text).toContain('ready on 3000');
    helper.end('done', 'All links work. sk-abcdefghijklmnopqrstuvwxyz1234567890');
    completeJob(job.jobId, { exitCode: 1 });
    const { finished } = await listTasks('s', RUN);
    expect(finished.map((task) => [task.kind, task.state, task.note]).sort()).toEqual([['command', 'failed', 'Exit code 1'], ['helper', 'done', undefined]]);
    expect((await readTask('s', RUN, `helper:${RUN}/h1`))?.report).toMatch(/^All links work\. (?!sk-abcdefghijklmnopqrstuvwxyz)/);
  });

  it('stops one, then all, and says so of a command that was stopped', async () => {
    const helper = beginHelperWork({ runId: RUN, id: 'h2', role: 'verifier', task: 'Look', read: () => [] });
    const job = startBackgroundJob('sleep 99', undefined, RUN);
    const controller = new AbortController();
    jobControllers.set(job.jobId, { runId: RUN, controller });
    expect(await stopTasks('s', RUN, `helper:${RUN}/h2`)).toBe(1);
    expect(helper.signal.aborted).toBe(true);
    expect(controller.signal.aborted).toBe(false);
    expect(await stopTasks('s', RUN)).toBe(1);
    expect(controller.signal.aborted).toBe(true);
    // The reason tells the agent not to start it again.
    expect(controller.signal.reason).toBe('stopped by the person');
    completeJob(job.jobId, { exitCode: 143, stopped: true });
    helper.end('stopped');
    expect((await listTasks('s', RUN)).finished.every((task) => task.state === 'stopped')).toBe(true);
  });

  it('answers nothing for a task of another run', async () => {
    const job = startBackgroundJob('echo hi', undefined, 'run:2:other');
    expect(await readTask('s', RUN, `command:${job.jobId}`)).toBeNull();
    expect(await stopTasks('s', RUN, `command:${job.jobId}`)).toBe(0);
  });

  it('keeps secrets out of what is shown', () => {
    const steps = helperSteps([{ role: 'assistant', content: 'key sk-abcdefghijklmnopqrstuvwxyz1234567890', toolCalls: [] }]);
    expect(steps[0]?.text).not.toContain('abcdefghijklmnopqrstuvwxyz1234567890');
  });

  it('shows the words a helper is still writing, before the turn is saved', async () => {
    beginHelperWork({ runId: RUN, id: 'h-live', role: 'explorer', task: 'Look', read: () => [] });
    noteHelperDraft(RUN, 'h-live', 'Still reading', true);
    noteHelperDraft(RUN, 'h-live', ' the README.');
    expect(readHelperWork(RUN, 'h-live')?.steps).toEqual([{ kind: 'said', text: 'Still reading the README.' }]);
  });

  it('still opens a finished helper after its conversation is gone from memory', async () => {
    const helper = beginHelperWork({ runId: RUN, id: 'h1', role: 'explorer', task: 'Check the links.\nAll of them.', read: () => thread });
    helper.end('done', 'All links work.');
    forgetHelperWorkMemory();
    expect(readHelperWork(RUN, 'h1')?.report).toBe('All links work.');
    const { finished } = await listTasks('s', RUN);
    expect(finished.map((task) => [task.kind, task.title, task.state])).toEqual([['helper', 'Check the links.', 'done']]);
    expect((await readTask('s', RUN, `helper:${RUN}/h1`))?.steps).toEqual([{ kind: 'said', text: 'Reading the README first.' }, { kind: 'did', text: 'Read README.md', detail: 'No such file', failed: true }]);
    expect((await readTask('s', RUN, `helper:${RUN}/h1`))?.report).toBe('All links work.');
  });

  it('keeps an earlier helper after later helpers fill the in-memory cap', async () => {
    const first = beginHelperWork({ runId: RUN, id: 'h1', role: 'explorer', task: 'First look', read: () => thread });
    first.end('done', 'First report');
    for (let n = 2; n <= 81; n += 1) {
      const helper = beginHelperWork({ runId: RUN, id: `h${n}`, role: 'explorer', task: `Look ${n}`, read: () => [] });
      helper.end('done', `Report ${n}`);
    }
    expect(readHelperWork(RUN, 'h1')?.report).toBe('First report');
    expect((await readTask('s', RUN, `helper:${RUN}/h1`))?.report).toBe('First report');
    expect((await readTask('s', RUN, `helper:${RUN}/h1`))?.steps?.[0]).toEqual({ kind: 'said', text: 'Reading the README first.' });
  });
});

describe('a file whose text ends with the closing mark', () => {
  it('loses that line and nothing else', () => {
    expect(withoutEndMark('const a = 1;\n@@END_OF_FILE@@')).toBe('const a = 1;\n');
    expect(withoutEndMark('const a = 1;\n@@END_OF_FILE@@\n')).toBe('const a = 1;\n');
    for (const text of ["const mark = '@@END_OF_FILE@@';\n", 'a\n@@END_OF_FILE@@\nb', '']) expect(withoutEndMark(text)).toBe(text);
  });

  it('loses it in the new text of an edit too, unless the edit is about the mark', () => {
    expect(withoutEndMarkIn('};\nmore();\n@@END_OF_FILE@@', '};')).toBe('};\nmore();');
    expect(withoutEndMarkIn('};\nmore();\n@@END_OF_FILE@@\n', '};\n')).toBe('};\nmore();\n');
    expect(withoutEndMarkIn('b\n@@END_OF_FILE@@', 'a\n@@END_OF_FILE@@')).toBe('b\n@@END_OF_FILE@@');
    expect(withoutEndMarkIn('b\n', 'a')).toBe('b\n');
  });
});

describe('a background command that ends in &', () => {
  it('loses only that &', () => {
    expect(withoutTrailingAmpersand('npm run dev &')).toBe('npm run dev');
    for (const line of ['a && b', 'a & b', 'echo \\&', 'echo hi']) expect(withoutTrailingAmpersand(line)).toBe(line);
  });
});

describe('a foreground command that leaves a process behind', () => {
  it('is told from one that ends what it started, and from other uses of &', () => {
    for (const line of ['npm run dev &', 'serve > /tmp/a.log 2>&1 & echo $!', 'serve & echo "PID=$!"; sleep 1; cat a.log', 'nohup serve & disown']) expect(leavesProcessBehind(line), line).toBe(true);
    for (const line of ['a && b', 'npm test 2>&1', 'serve & sleep 2; curl localhost; kill $!', 'a & b & wait', 'curl "x?a=1&b=2"', 'make &> log']) expect(leavesProcessBehind(line), line).toBe(false);
  });
});
