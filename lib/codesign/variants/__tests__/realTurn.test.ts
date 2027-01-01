/**
 * One version made through the real design turn (runTurnWithRepair, the agent loop, the tools and the store), with only the
 * network replaced by a script. The script asks for a token change, then ends. The copy changes; the design does not, until Keep.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { setLiveTurnForTests } from '@/lib/agent/providers';
import type { AssistantTurn } from '@/lib/agent/providers/types';
import { runTurnWithRepair } from '@/lib/codesign/agent/repair';
import { applyChange, createDesign, duplicateDesign, readDesign, trashDesign } from '../../store';
import { newJob, runJob, type RunDeps } from '../run';
import { keepVersion } from '../keep';
import { applyChange as realApply } from '../../store';

let root: string;
beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'codesign-real-turn-'));
  process.env.CODOPTIC_STATE_DIR = root;
});
afterAll(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  await rm(root, { recursive: true, force: true });
});
afterEach(() => setLiveTurnForTests(null));

/** The scripted model: each call answers with the next turn of the script. */
function scripted(turns: AssistantTurn[]) {
  const queue = [...turns];
  const seen: number[] = [];
  setLiveTurnForTests(async function* () {
    seen.push(queue.length);
    const next = queue.shift();
    if (!next) throw new Error('scripted turns exhausted');
    if (next.text) yield { type: 'text_delta', delta: next.text };
    yield { type: 'final', turn: next };
  });
  return seen;
}

const SESSION = { providerId: 'openai' as const, model: 'scripted', apiKey: 'test-key' };

describe('one version through the real design turn', () => {
  it('a scripted model changes the copy through the real tools; the design is kept only when Keep is pressed', async () => {
    const made = await createDesign({ title: 'Real turn', kind: 'screen' });
    const before = JSON.stringify(await readDesign(made.id));
    const calls = scripted([
      { text: '', toolCalls: [{ id: 'c1', name: 'set_tokens', input: { tokens: { 'colour-accent': '#0a7a4b' } } }], stopReason: 'tool_use' },
      { text: 'Made the version.', toolCalls: [], stopReason: 'end_turn' },
      // The second version (count 2) gets its own turn; with none left the script throws and the retry waits 30 s.
      { text: 'Made the second version.', toolCalls: [], stopReason: 'end_turn' },
    ]);
    const deps: RunDeps = {
      duplicate: (id) => duplicateDesign(id),
      discard: (id) => trashDesign(id),
      turn: async (copyId, prompt, signal) => {
        const { turn } = await runTurnWithRepair(copyId, { ...SESSION, message: prompt }, () => undefined, signal);
        return { ok: turn.reason === 'answered', steps: 0, text: turn.text, outage: turn.reason === 'error' };
      },
      changed: async (designId, copyId) => JSON.stringify((await readDesign(designId))!.tokens) !== JSON.stringify((await readDesign(copyId))!.tokens),
      save: async () => undefined,
    };
    const job = await runJob(newJob({ designId: made.id, baseRevision: made.revision, request: 'An accent colour', count: 2 }), deps);
    expect(calls.length).toBeGreaterThanOrEqual(2);
    expect(job.versions[0]!.status).toBe('done');
    const copy = (await readDesign(job.versions[0]!.copyId!))!;
    expect(copy.tokens.some((t) => t.name === 'colour-accent')).toBe(true);
    expect(JSON.stringify(await readDesign(made.id))).toBe(before);
    const kept = await keepVersion(job, 1, { read: readDesign, applyChange: realApply, copyAssets: async () => undefined, discard: trashDesign }, 'real-keep');
    expect(kept.ok).toBe(true);
    expect((await readDesign(made.id))!.tokens.some((t) => t.name === 'colour-accent')).toBe(true);
    void applyChange;
  }, 120_000);
});
