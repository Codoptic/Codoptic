import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// C12: a compare of examples without a code check is judged by the session's model, not refused with "not connected yet".
const compare = vi.fn(async (_options: unknown) => ({ verdict: { headline: 'ok', examples: [], notProven: '' }, runsFinished: 0, runsPlanned: 0, stopped: false, runs: 1 }));
vi.mock('@/lib/code-space/eval/compareItem', () => ({ compareCodeSpaceItem: compare }));
vi.mock('@/lib/code-space/eval/caseStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/code-space/eval/caseStore')>()),
  listCases: vi.fn(async () => ({ cases: [{ id: 'c1', input: 'Say hi', expected: 'hi', checks: [] }] })),
}));

vi.mock('@/lib/security/pathGuard', () => ({ guardPath: (value: string) => ({ ok: true, resolved: value }) }));

let root: string;
beforeAll(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'eval-route-'));
  process.env.CODOPTIC_STATE_DIR = root;
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('C12: the compare route judges examples without a code check', () => {
  it('starts the comparison with a model judge, not a refusal, and answers at once with its id', async () => {
    const { POST } = await import('../route');
    const body = {
      do: 'compare', compareId: 'abcd1234', projectRoot: root, item: 'skill:hello', copy: 'empty',
      baseline: { label: 'Now', text: 'Say hi.' }, candidate: { label: 'Changed', text: 'Say hello.' }, runs: 1,
      // A key is sent with the comparison: without one the route refuses before any run (see providerKeyMissing).
      model: { providerId: 'freerouter', model: 'free-model', apiKey: 'test-key-not-real' },
    };
    const response = await POST(new Request('http://127.0.0.1/api/evals/code-space', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
    if (response.status !== 202) throw new Error(`status ${response.status}: ${await response.text()}`);
    expect((await response.json()).compareId).toBe('abcd1234');
    await vi.waitFor(() => expect(compare).toHaveBeenCalledTimes(1));
    const options = compare.mock.calls[0]![0] as { judge: unknown; onProgress: unknown };
    expect(typeof options.judge).toBe('function');
    expect(typeof options.onProgress).toBe('function');
  });

  it('the job reads back as done with its result, and an unknown id reads as not found', async () => {
    const { GET } = await import('../route');
    await vi.waitFor(async () => {
      const job = await (await GET(new Request('http://127.0.0.1/api/evals/code-space?compareId=abcd1234'))).json();
      expect(job.state).toBe('done');
    });
    const missing = await GET(new Request('http://127.0.0.1/api/evals/code-space?compareId=nosuchjob'));
    expect(missing.status).toBe(404);
  });

  it('an example is edited and deleted through the route (C13)', async () => {
    const { saveCase, caseDir } = await import('@/lib/code-space/eval/caseStore');
    const { readFileSync } = await import('node:fs');
    const { POST } = await import('../route');
    const saved = await saveCase(root, 'skill:hello', { input: 'Say hi to Sam', expected: 'Hi' }, 5);
    if (!saved.ok) throw new Error(saved.reason);
    const call = (body: Record<string, unknown>) => POST(new Request('http://127.0.0.1/api/evals/code-space', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
    const edited = await call({ do: 'edit', projectRoot: root, item: 'skill:hello', id: saved.id, expected: 'Hi Sam' });
    expect(edited.status).toBe(200);
    expect(JSON.parse(readFileSync(path.join(caseDir(root, 'skill:hello')!, `${saved.id}.json`), 'utf8')).expected).toBe('Hi Sam');
    const refused = await call({ do: 'edit', projectRoot: root, item: 'skill:hello', id: saved.id, checks: [{ kind: 'fileExists', path: '../x' }] });
    expect(refused.status).toBe(409);
    const removed = await call({ do: 'delete', projectRoot: root, item: 'skill:hello', id: saved.id });
    expect((await removed.json()).deleted).toBe(true);
  });

  it('the text of a project agent or skill is read from its file (C17)', async () => {
    const { mkdirSync, writeFileSync } = await import('node:fs');
    mkdirSync(path.join(root, '.codoptic', 'skills', 'hello'), { recursive: true });
    writeFileSync(path.join(root, '.codoptic', 'skills', 'hello', 'SKILL.md'), 'Say hi.\n');
    const { POST } = await import('../route');
    const read = await POST(new Request('http://127.0.0.1/api/evals/code-space', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ do: 'text', projectRoot: root, item: 'skill:hello' }) }));
    expect(read.status).toBe(200);
    expect((await read.json()).text).toBe('Say hi.\n');
    const missing = await POST(new Request('http://127.0.0.1/api/evals/code-space', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ do: 'text', projectRoot: root, item: 'skill:nothere' }) }));
    expect(missing.status).toBe(404);
  });
});

describe('E3: an example is added by hand, and its words are kept', () => {
  const call = async (body: Record<string, unknown>) => {
    const { POST } = await import('../route');
    return POST(new Request('http://127.0.0.1/api/evals/code-space', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
  };

  it('adds an example with a check, refuses the same input twice, and refuses an empty input', async () => {
    const { caseDir } = await import('@/lib/code-space/eval/caseStore');
    const { readdirSync, readFileSync } = await import('node:fs');
    const added = await call({ do: 'add', projectRoot: root, item: 'agent:typed-by-hand', input: 'List the notes', expected: 'Bullet points', checks: [{ kind: 'contains', text: 'notes' }] });
    expect(added.status).toBe(201);
    const again = await call({ do: 'add', projectRoot: root, item: 'agent:typed-by-hand', input: 'List the notes', expected: 'Other words' });
    expect(again.status).toBe(409);
    expect((await again.json()).error).toContain('already saved');
    const empty = await call({ do: 'add', projectRoot: root, item: 'agent:typed-by-hand', input: '   ', expected: 'x' });
    expect(empty.status).toBe(409);
    expect((await empty.json()).error).toContain('no input');
    const files = readdirSync(caseDir(root, 'agent:typed-by-hand')!).filter((name) => name.endsWith('.json'));
    expect(files).toHaveLength(1);
    const saved = JSON.parse(readFileSync(path.join(caseDir(root, 'agent:typed-by-hand')!, files[0]!), 'utf8'));
    expect(saved.checks).toEqual([{ kind: 'contains', text: 'notes' }]);
    expect(saved.expectedFromRun).toBe(false);
  });
});
