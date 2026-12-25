import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { finishCancelled } from '../run/shared';
import type { CodeAgentContext } from '../toolExecutor';

// A run that hits its wall-clock limit is a failure, not a cancel the user asked for (audit tool-loop F9).

function context(): CodeAgentContext {
  return { root: process.cwd(), ledger: new Map(), runId: 'run-t' } as unknown as CodeAgentContext;
}

async function finishWith(signal: AbortSignal | undefined) {
  const types: string[] = [];
  const payloads: unknown[] = [];
  const done: unknown[] = [];
  await finishCancelled(
    context(),
    (event) => {
      done.push(event);
    },
    async (type, payload) => {
      types.push(type);
      payloads.push(payload);
    },
    signal,
  );
  return { types, payloads, done };
}

describe('finishCancelled (tool-loop F9)', () => {
  it('reports a user stop as cancelled', async () => {
    const controller = new AbortController();
    controller.abort(new DOMException('stopped by user', 'AbortError'));
    const { types } = await finishWith(controller.signal);
    expect(types).toEqual(['run.cancelled']);
  });

  it('reports a wall-clock timeout as a failure with the reason', async () => {
    const signal = AbortSignal.timeout(1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const { types, payloads } = await finishWith(signal);
    expect(types).toEqual(['run.failed']);
    expect(JSON.stringify(payloads[0])).toContain('time limit');
  });
});

describe('what a stopped run leaves', () => {
  it('removes files that never got their text, keeps the rest, and names only a rewind point that was saved', async () => {
    const root = mkdtempSync(path.join(process.cwd(), '.tmp-stopped-'));
    try {
      for (const [name, text] of [['empty.js', ''], ['next.js', ''], ['done.js', 'x'], ['kept-empty.js', '']] as const) writeFileSync(path.join(root, name), text);
      const entry = (afterContent: string) => ({ beforeContent: '', afterContent, deleted: false, existedBefore: false });
      const saved = vi.fn(async () => undefined);
      const ctx = {
        root, runId: 'run-stopped', projectId: 'p', onCheckpoint: saved,
        ledger: new Map([['empty.js', entry('')], ['next.js', entry('')], ['done.js', entry('x')], ['kept-empty.js', entry('')]]),
        longWrite: { path: 'empty.js', reason: '', replies: 0, queue: [{ path: 'next.js', reason: '' }] },
      } as unknown as CodeAgentContext;
      const end = vi.fn(async (_type: string, _payload: unknown) => undefined);
      await finishCancelled(ctx, () => undefined, end as never);
      expect(['empty.js', 'next.js', 'done.js', 'kept-empty.js'].map((name) => existsSync(path.join(root, name)))).toEqual([false, false, true, true]);
      const payload = end.mock.calls[0]![1] as { filesChanged: string[]; revertCheckpointId?: string };
      expect(payload.filesChanged).toEqual(['done.js', 'kept-empty.js']);
      expect(saved).toHaveBeenCalledWith(expect.objectContaining({ id: payload.revertCheckpointId }));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
