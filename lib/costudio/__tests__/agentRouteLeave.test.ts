// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

let resume: () => void = () => undefined;
let seen: AbortSignal | undefined;
vi.mock('@/lib/costudio/agent/loop', () => ({
  runFilmTurn: vi.fn(async (o: { signal: AbortSignal; emit: (e: unknown) => void }) => {
    seen = o.signal;
    await new Promise<void>((done) => { resume = done; });
    o.emit({ type: 'done', reason: o.signal.aborted ? 'stopped' : 'done', text: 'The title is on the last shot.' });
  }),
}));
vi.mock('@/lib/costudio/service', async (original) => ({ ...(await original<object>()), filmStream: vi.fn(async () => ({ ok: true, stream: async function* () {} })) }));

let root: string;
beforeAll(async () => { root = await mkdtemp(path.join(os.tmpdir(), 'costudio-leave-')); process.env.CODOPTIC_STATE_DIR = root; });
afterAll(async () => { delete process.env.CODOPTIC_STATE_DIR; await rm(root, { recursive: true, force: true }); });

it('finishes and saves a turn after the page that started it has closed', async () => {
  const { createProject } = await import('../store');
  const { chatState } = await import('../chat');
  const { POST } = await import('@/app/api/costudio/agent/route');
  const film = await createProject({ idea: 'A film about the garden day' });
  const page = new AbortController();
  const res = await POST(new Request('http://127.0.0.1/api/costudio/agent', { method: 'POST', signal: page.signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectId: film.id, message: 'Add a title to the last shot' }) }));
  const reader = res.body!.getReader();
  await reader.read();
  await vi.waitFor(() => expect(seen).toBeDefined());
  page.abort();
  await reader.cancel();
  expect(seen!.aborted).toBe(false);
  expect((await chatState(film.id)).running).toBe(true);
  resume();
  await vi.waitFor(async () => expect((await chatState(film.id)).running).toBe(false));
  const { lines } = await chatState(film.id);
  expect(lines.map((l) => [l.who, l.text, l.end])).toEqual([['person', 'Add a title to the last shot', undefined], ['agent', 'The title is on the last shot.', 'done']]);
});
