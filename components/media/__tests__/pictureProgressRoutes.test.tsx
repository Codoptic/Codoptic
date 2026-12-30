// @vitest-environment happy-dom
/** The picture line over its routes: a failed read keeps the line, a 404 ends it, Try again follows the new job, and a paid job asks first. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PictureProgress } from '../PictureProgress';

const view = (over: Record<string, unknown>) => ({
  id: 'job1234567', owner: 'code', tier: 'local', model: 'local/z-image-turbo', prompt: 'a fox', status: 'running', progress: 'Making the picture.',
  seconds: 12, terminal: false, canStop: true, count: 1, outputs: [], estimateUsd: null, needsApproval: false, ...over,
});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === name) ?? null;
const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

describe('the picture line over its routes', () => {
  it('a failed status read keeps the last line and reads again', async () => {
    let reads = 0;
    vi.stubGlobal('fetch', async () => {
      reads += 1;
      if (reads === 1) return json({ job: view({}) });
      if (reads === 2) throw new TypeError('network down');
      return json({ job: view({ progress: 'Checking the picture.', seconds: 14 }) });
    });
    await act(async () => root.render(<PictureProgress jobId="job1234567" />));
    await wait(30);
    expect(host.textContent).toContain('Making the picture.');
    // One second to the failed read, then two seconds to the read that follows it: the line then follows the job again.
    await wait(3_200);
    expect(host.textContent).toContain('Checking the picture.');
    expect(host.textContent).not.toContain('no longer known');
  });

  it('only a 404 ends the line', async () => {
    vi.stubGlobal('fetch', async () => json({ error: { message: 'gone' } }, 404));
    await act(async () => root.render(<PictureProgress jobId="job1234567" />));
    await wait(30);
    expect(host.textContent).toContain('This picture is no longer known here.');
  });

  it('Try again follows the new job, not the old one', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.endsWith('/again')) return json({ job: view({ id: 'job7654321', status: 'queued', progress: 'Waiting for its turn.' }), needsApproval: false });
      if (url.endsWith('/job7654321')) return json({ job: view({ id: 'job7654321', status: 'done', progress: 'Done.', terminal: true, canStop: false }) });
      return json({ job: view({ status: 'failed', progress: 'Failed.', terminal: true, canStop: false, error: 'The program stopped.' }) });
    });
    await act(async () => root.render(<PictureProgress jobId="job1234567" />));
    await wait(30);
    await act(async () => button('Try again')!.click());
    await wait(1_200);
    expect(calls).toContain('GET /api/pictures/jobs/job7654321');
    expect(host.textContent).toContain('Picture ready.');
  });

  it('a paid picture shows its cost and waits for a yes; Approve starts it', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url.endsWith('/approve')) return json({ job: view({ status: 'queued', progress: 'Approved. Starting.', needsApproval: false, tier: 'paid', model: 'openai/x', estimateUsd: 0.04 }) });
      return json({ job: view({ status: 'needs_approval', needsApproval: true, tier: 'paid', model: 'openai/x', estimateUsd: 0.04, progress: 'Waiting for approval.' }) });
    });
    await act(async () => root.render(<PictureProgress jobId="job1234567" />));
    await wait(30);
    expect(host.textContent).toContain('Estimated cost $0.04');
    expect(calls.filter((c) => c.startsWith('GET')).length).toBe(1);
    await act(async () => button('Approve and make it')!.click());
    await wait(20);
    expect(calls).toContain('POST /api/pictures/jobs/job1234567/approve');
  });
});
