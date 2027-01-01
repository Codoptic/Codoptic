import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { afterEach, expect, it, vi } from 'vitest';
import { AgentRuntime } from '@/lib/code-space/runtime/agentRuntime';
import { CLIENT_KIND_HEADER, listActiveRuns } from '@/lib/code-space/runtime/runClients';
import { POST } from '../route';

vi.mock('@/lib/security/pathGuard', () => ({ guardPath: (root: string) => ({ ok: true, resolved: root }) }));
afterEach(() => vi.restoreAllMocks());

async function signalAfterLeaving(headers: Record<string, string> = {}): Promise<boolean> {
  let given: AbortSignal | undefined;
  let finish = () => {};
  vi.spyOn(AgentRuntime.prototype, 'resumeValidation').mockImplementation(async (_request, _emit, signal) => {
    given = signal;
    await new Promise<void>((resolve) => { finish = resolve; });
  });
  const page = new AbortController();
  const root = mkdtempSync(path.join(tmpdir(), 'validate-'));
  await POST(new NextRequest('http://127.0.0.1/api/code-space/runs/validate', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, signal: page.signal,
    body: JSON.stringify({ runId: 'run-1', projectRoot: root, projectName: 'demo', decision: 'confirm' }),
  }));
  await vi.waitFor(() => expect(given).toBeDefined());
  expect(listActiveRuns()).toMatchObject([{ runId: 'run-1', projectName: 'demo', attachedClients: 1 }]);
  page.abort();
  expect(listActiveRuns()).toMatchObject([{ runId: 'run-1', attachedClients: 0 }]);
  finish();
  await vi.waitFor(() => expect(listActiveRuns()).toEqual([]));
  return given!.aborted;
}

it('goes on checking a kept change after the person leaves the page, and is listed as active until it ends', async () => {
  expect(await signalAfterLeaving()).toBe(false);
});

it('ends with a command-line client, which cannot come back', async () => {
  expect(await signalAfterLeaving({ [CLIENT_KIND_HEADER]: 'headless' })).toBe(true);
});
