// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HealthPage } from '../HealthPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
let host: HTMLDivElement | null = null;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  host?.remove();
  root = null;
  host = null;
  vi.unstubAllGlobals();
});

const REPORT = {
  checkedAt: '2026-12-27T10:00:00.000Z',
  overall: 'failed',
  results: [
    { id: 'node', name: 'Node version', status: 'ok', found: 'Node 22 is running.', fix: null },
    { id: 'providers', name: 'Model providers', status: 'failed', found: 'OpenAI refused the key.', fix: 'Replace the OpenAI key on your Mac.' },
  ],
};

async function run(answer: unknown) {
  const sent: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    sent.push(`${init?.method ?? 'GET'} ${url}`);
    // The phone's gateway takes nothing but JSON; without it every check was refused.
    if (new Headers(init?.headers).get('content-type') !== 'application/json') return new Response(JSON.stringify({ error: { message: 'Only JSON is accepted.' } }), { status: 415 });
    return new Response(JSON.stringify(answer), { status: 200 });
  }));
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => root!.render(<HealthPage live onSaid={() => undefined} />));
  return { sent, page: host };
}

describe('health checks on the phone', () => {
  it('runs nothing when it opens, and says so', async () => {
    const { sent, page } = await run(REPORT);
    expect(sent).toEqual([]);
    expect(page.textContent).toContain('Not run yet');
  });

  it('runs the Mac’s checks on request and shows each result with its plain fix', async () => {
    const { sent, page } = await run(REPORT);
    await act(async () => Array.from(page.querySelectorAll('button')).find((item) => item.textContent?.trim() === 'Run checks')!.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(sent).toContain('POST /api/phone/health');
    expect(page.textContent).toContain('Model providers');
    expect(page.textContent).toContain('OpenAI refused the key.');
    expect(page.textContent).toContain('Replace the OpenAI key on your Mac.');
    expect(page.textContent).toContain('Node 22 is running.');
    expect(page.textContent).not.toContain('Fix: null');
  });

  it('says plainly when the checks did not run, and keeps the Run button', async () => {
    const { page } = await run({ error: { message: 'The health checks could not run. Restart Codoptic and try again.' } });
    await act(async () => Array.from(page.querySelectorAll('button')).find((item) => item.textContent?.trim() === 'Run checks')!.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(page.querySelector('[role="alert"]')?.textContent).toContain('could not run');
  });
});
