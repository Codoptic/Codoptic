// @vitest-environment happy-dom
/** The picture line: what is happening and the seconds, Stop that ends it, Try again and Change it after, and the same state after a reload. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PictureProgress } from '../PictureProgress';

const view = (over: Record<string, unknown>) => ({
  id: 'job1234567', owner: 'code', tier: 'local', model: 'local/z-image-turbo', prompt: 'a fox', status: 'running', progress: 'Making the picture.',
  seconds: 12, terminal: false, canStop: true, count: 1, outputs: [], ...over,
});

let host: HTMLDivElement;
let root: Root;
let answers: Array<Record<string, unknown>>;
let calls: string[];
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  calls = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${url}`);
    if (url.includes('/picture/1')) return new Response(new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' }));
    const next = answers.length > 1 ? answers.shift()! : answers[0]!;
    return new Response(JSON.stringify({ job: next }), { status: 200, headers: { 'content-type': 'application/json' } });
  });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === name) ?? null;

describe('the picture line', () => {
  it('shows what is happening and the seconds after a reload, with Stop', async () => {
    answers = [view({ progress: 'Making the picture.', seconds: 12 })];
    await act(async () => root.render(<PictureProgress jobId="job1234567" />));
    await tick();
    expect(host.textContent).toContain('Making the picture. 12 s');
    expect(button('Stop')).not.toBeNull();
  });

  it('Stop ends the job, and the line says it stopped with nothing saved', async () => {
    answers = [view({}), view({ status: 'cancelled', progress: 'Cancelled.', terminal: true, canStop: false, error: 'Cancelled.' })];
    await act(async () => root.render(<PictureProgress jobId="job1234567" />));
    await tick();
    await act(async () => button('Stop')!.click());
    await tick();
    expect(calls).toContain('POST /api/pictures/jobs/job1234567/stop');
    expect(host.textContent).toContain('Stopped. Nothing was saved.');
    expect(button('Try again')).not.toBeNull();
  });

  it('a finished picture offers Change it with the job, and Use it', async () => {
    answers = [view({ status: 'done', progress: 'Done.', terminal: true, canStop: false, outputs: [{ index: 1, format: 'png' }] })];
    const changed = vi.fn();
    const used = vi.fn();
    await act(async () => root.render(<PictureProgress jobId="job1234567" onChangeIt={changed} onUse={used} />));
    await tick();
    expect(host.textContent).toContain('Picture ready.');
    await act(async () => button('Change it')!.click());
    await tick();
    await act(async () => button('Use it')!.click());
    await tick();
    expect(changed).toHaveBeenCalledWith(expect.objectContaining({ prompt: 'a fox' }), expect.any(File));
    expect(used).toHaveBeenCalledWith(expect.objectContaining({ prompt: 'a fox' }), expect.any(File));
  });

  it('Try again makes a new picture from the same words', async () => {
    answers = [view({ status: 'failed', progress: 'Failed.', terminal: true, canStop: false, error: 'The program stopped.' }), view({})];
    await act(async () => root.render(<PictureProgress jobId="job1234567" />));
    await tick();
    expect(host.textContent).toContain('The program stopped.');
    await act(async () => button('Try again')!.click());
    await tick();
    expect(calls).toContain('POST /api/pictures/jobs/job1234567/again');
    expect(host.textContent).toContain('Making the picture.');
  });
});
