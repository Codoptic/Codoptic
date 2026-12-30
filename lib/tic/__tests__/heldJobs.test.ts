/** Browser and screen steps run as jobs: one at a time holds the browser or the screen, and Stop or a crash lets the next one run. */
import { describe, expect, it } from 'vitest';
import { listJobs, stopJob } from '../jobs';
import { asHeldJob } from '../toolJobs';
import type { TicTool, ToolContext } from '../tool';
import { useStateDir } from './adversary-harness';

const TIC = 'tic_held_jobs';
useStateDir();

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A tool whose run is the given function, shaped as a Tic tool. */
function fakeTool(name: string, run: (input: Record<string, unknown>, context: ToolContext) => Promise<{ text: string; failed?: boolean }>): TicTool {
  return { spec: { name, description: name, inputSchema: {} }, describe: () => ({ kind: 'read', preview: name }), run } as unknown as TicTool;
}

const ctx = { ticId: TIC, via: 'telegram' as const };

describe('browser and screen steps as jobs', () => {
  it('a browser step waits while another step holds the browser, says what it waits for, and runs when it is free', async () => {
    let release = () => {};
    const open = asHeldJob(fakeTool('open_page', () => new Promise((resolve) => { release = () => resolve({ text: 'First page opened.' }); })), 'browser');
    const read = asHeldJob(fakeTool('read_page', async () => ({ text: 'Second page read.' })), 'browser');
    const firstRun = open.run({}, ctx);
    await sleep(50);
    const secondRun = read.run({}, ctx);
    await sleep(50);
    const waiting = (await listJobs(TIC)).find((job) => job.name === 'Browser: read page');
    expect(waiting).toMatchObject({ state: 'waiting' });
    expect(waiting!.progress).toBe('Waiting: “Browser: open page” is using the browser.');
    release();
    expect(await firstRun).toEqual({ text: 'First page opened.' });
    expect(await secondRun).toEqual({ text: 'Second page read.' });
  });

  it('Stop releases the browser: the step is stopped, and the one waiting for the browser runs', async () => {
    const open = asHeldJob(fakeTool('open_page', (_input, context) => new Promise((resolve) => {
      context.signal?.addEventListener('abort', () => resolve({ text: 'Stopped page.' }));
    })), 'browser');
    const read = asHeldJob(fakeTool('read_page', async () => ({ text: 'Second page read.' })), 'browser');
    const firstRun = open.run({}, ctx);
    await sleep(50);
    const secondRun = read.run({}, ctx);
    await sleep(50);
    const running = (await listJobs(TIC)).find((job) => job.name === 'Browser: open page' && job.state === 'running');
    expect(running).toBeDefined();
    await stopJob(TIC, running!.id);
    await firstRun;
    expect(await secondRun).toEqual({ text: 'Second page read.' });
  });

  it('a crash releases the browser, the crashed step fails as it would without a job, and the next one runs', async () => {
    const open = asHeldJob(fakeTool('open_page', async () => { throw new Error('browser crashed'); }), 'browser');
    const read = asHeldJob(fakeTool('read_page', async () => ({ text: 'Second page read.' })), 'browser');
    await expect(open.run({}, ctx)).rejects.toThrow('browser crashed');
    expect(await read.run({}, ctx)).toEqual({ text: 'Second page read.' });
  });

  it('a step that was refused is listed as failed, not done', async () => {
    const open = asHeldJob(fakeTool('open_page', async () => ({ text: 'Not a public web address.', failed: true })), 'browser');
    await open.run({}, ctx);
    expect((await listJobs(TIC)).at(-1)).toMatchObject({ state: 'failed', summary: 'Not a public web address.' });
  });

  it('is marked unsafe to repeat, so a restart never runs it again on its own', async () => {
    const open = asHeldJob(fakeTool('open_page', async () => ({ text: 'Opened.' })), 'browser');
    await open.run({}, ctx);
    const job = (await listJobs(TIC)).find((item) => item.name === 'Browser: open page');
    expect(job).toMatchObject({ kind: 'browser', holds: 'browser', safe: false });
  });
});
