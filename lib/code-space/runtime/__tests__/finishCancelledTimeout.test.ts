import { describe, expect, it } from 'vitest';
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
