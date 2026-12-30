import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/code-space/runs/start/route';

type Start = { ok: boolean; runId?: string; error?: string; refusal?: string; offerOwnCopy?: boolean };
const started = vi.fn(async (_input: unknown): Promise<Start> => ({ ok: true, runId: 'run:1:abc' }));
vi.mock('@/lib/code-space/runtime/detachedRun', () => ({ startDetachedRun: (input: unknown) => started(input) }));

type Followed = { ok: true; runId: string } | { ok: false; reason: string; message: string } | null;
const followed = vi.fn(async (_session: string, _words: string): Promise<Followed> => null);
vi.mock('@/lib/code-space/runtime/followSession', () => ({ followSession: (session: string, words: string) => followed(session, words) }));

const made: string[] = [];
let project = '';
let file = '';
const post = (value: unknown) =>
  POST(new Request('http://127.0.0.1/api/code-space/runs/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: typeof value === 'string' ? value : JSON.stringify(value) }));
const valid = () => ({ projectRoot: project, prompt: 'Add a test for the parser', mode: 'code' });

beforeAll(() => {
  project = mkdtempSync(path.join(process.cwd(), '.tmp-start-project-'));
  made.push(project);
  file = path.join(project, 'note.txt');
  writeFileSync(file, 'not a folder');
});

afterAll(() => {
  for (const item of made) rmSync(item, { recursive: true, force: true });
});

beforeEach(() => started.mockClear());

describe('POST /api/code-space/runs/start', () => {
  it('starts a run on the folder and returns its id', async () => {
    const response = await post(valid());
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ runId: 'run:1:abc' });
    expect(started).toHaveBeenCalledWith(expect.objectContaining({ projectRoot: project, prompt: 'Add a test for the parser', mode: 'code' }));
  });

  it('passes on the conversation a follow-up joins, and refuses an id that is not a plain word', async () => {
    const response = await post({ ...valid(), sessionId: 'sess_follow_1' });
    expect(response.status).toBe(201);
    expect(started).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'sess_follow_1' }));
    started.mockClear();
    expect((await post({ ...valid(), sessionId: 'has a space and ../' })).status).toBe(400);
    expect(started).not.toHaveBeenCalled();
  });

  it('carries on a conversation that has had a run, rather than starting it again with no memory', async () => {
    followed.mockResolvedValueOnce({ ok: true, runId: 'run:2:def' });
    const response = await post({ ...valid(), sessionId: 'sess_follow_1' });
    expect(await response.json()).toEqual({ runId: 'run:2:def' });
    expect(followed).toHaveBeenLastCalledWith('sess_follow_1', 'Add a test for the parser');
    expect(started).not.toHaveBeenCalled();
    followed.mockResolvedValueOnce({ ok: false, reason: 'gone', message: 'The conversation has moved on.' });
    const refused = await post({ ...valid(), sessionId: 'sess_follow_1' });
    expect([refused.status, await refused.json()]).toEqual([409, { error: 'The conversation has moved on.' }]);
    expect(started).not.toHaveBeenCalled();
  });

  it('refuses an autonomy or an unknown setting from the caller, rather than silently ignoring it', async () => {
    for (const extra of [{ autonomy: 'full_access_local' }, { scaleProfile: 'full_access_local' }, { apiKey: 'sk-x' }]) {
      const response = await post({ ...valid(), ...extra });
      expect(response.status, JSON.stringify(extra)).toBe(400);
    }
    expect(started).not.toHaveBeenCalled();
  });

  it('refuses a relative project path, a missing folder, a file, and a bad mode', async () => {
    expect((await post({ ...valid(), projectRoot: 'relative/project' })).status).toBe(400);
    expect((await post({ ...valid(), projectRoot: path.join(project, 'missing') })).status).toBe(400);
    expect((await post({ ...valid(), projectRoot: file })).status).toBe(400);
    expect((await post({ ...valid(), mode: 'full_access' })).status).toBe(400);
    expect(started).not.toHaveBeenCalled();
  });

  it('refuses an empty prompt, an oversized prompt and malformed JSON', async () => {
    expect((await post({ ...valid(), prompt: '   ' })).status).toBe(400);
    expect((await post({ ...valid(), prompt: 'x'.repeat(8_001) })).status).toBe(400);
    expect((await post('{not json')).status).toBe(400);
    expect(started).not.toHaveBeenCalled();
  });

  it('accepts a goal only in code mode and bounds its hours', async () => {
    expect((await post({ ...valid(), mode: 'plan', goal: { condition: 'tests pass' } })).status).toBe(400);
    expect((await post({ ...valid(), goal: { condition: 'tests pass', maxHours: 5000 } })).status).toBe(400);
    expect((await post({ ...valid(), goal: { condition: 'tests pass', maxHours: 2 } })).status).toBe(201);
    expect(started).toHaveBeenLastCalledWith(expect.objectContaining({ goal: { condition: 'tests pass', maxHours: 2 } }));
  });

  it('passes ownCopy on to the run, and a busy git project says it can run in its own copy', async () => {
    const ok = await post({ ...valid(), ownCopy: true });
    expect(ok.status).toBe(201);
    expect(started.mock.calls[0]?.[0]).toMatchObject({ ownCopy: true });
    started.mockResolvedValueOnce({ ok: false, error: 'The project is busy with another run.', refusal: 'project_busy', offerOwnCopy: true });
    const busy = await post(valid());
    expect(busy.status).toBe(409);
    expect(await busy.json()).toMatchObject({ offerOwnCopy: true });
  });

  it('refuses an ownCopy that is not a yes or no', async () => {
    const response = await post({ ...valid(), ownCopy: 'yes' });
    expect(response.status).toBe(400);
    expect(started).not.toHaveBeenCalled();
  });

  it('answers 409 when the project is busy and 429 at the run limit, so a caller knows to wait', async () => {
    for (const [refusal, status] of [['project_busy', 409], ['run_limit', 429]] as const) {
      started.mockResolvedValueOnce({ ok: false, error: 'Busy.', refusal });
      expect((await post(valid())).status).toBe(status);
    }
  });

  it('says so, without a path, when the run cannot be started', async () => {
    started.mockResolvedValueOnce({ ok: false, error: 'The model key is missing.' });
    const response = await post(valid());
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'The model key is missing.' });
  });
});
