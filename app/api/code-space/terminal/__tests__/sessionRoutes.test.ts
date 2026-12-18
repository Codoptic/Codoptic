// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { createPtySession, disposePtySession, getPtySession } from '@/lib/code-space/runtime/ptySessionManager';
import { DELETE } from '../sessions/[sessionId]/route';
import { POST as input } from '../sessions/[sessionId]/input/route';
import { POST as resize } from '../sessions/[sessionId]/resize/route';
import { GET as stream } from '../sessions/[sessionId]/stream/route';

const ids: string[] = [];
afterEach(() => {
  for (const id of ids.splice(0)) disposePtySession(id);
});

/** Next 15+ passes route params as a Promise; these handlers must await it (audit: the terminal returned 404 for every session). */
const ctx = (sessionId: string) => ({ params: Promise.resolve({ sessionId }) });
const post = (body: unknown) => new Request('http://localhost/x', { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });

describe('terminal session routes read Promise params', () => {
  it('finds a live session for resize and input, and 404s only for an unknown id', async () => {
    const session = createPtySession(process.cwd(), 80, 24);
    ids.push(session.id);

    expect((await resize(post({ cols: 100, rows: 30 }), ctx(session.id))).status).toBe(200);
    expect((await input(post({ data: 'echo hi\n' }), ctx(session.id))).status).toBe(200);
    expect((await resize(post({ cols: 100, rows: 30 }), ctx('does-not-exist'))).status).toBe(404);
    expect((await input(post({ data: 'x' }), ctx('does-not-exist'))).status).toBe(404);
  });

  it('streams an existing session and 404s an unknown one', async () => {
    const session = createPtySession(process.cwd(), 80, 24);
    ids.push(session.id);
    const controller = new AbortController();
    const live = await stream(new Request('http://localhost/x', { signal: controller.signal }), ctx(session.id));
    expect(live.status).toBe(200);
    controller.abort();
    await live.body?.cancel().catch(() => undefined);
    expect((await stream(new Request('http://localhost/x'), ctx('does-not-exist'))).status).toBe(404);
  });

  it('deletes the session it is given', async () => {
    const session = createPtySession(process.cwd(), 80, 24);
    ids.push(session.id);
    await DELETE(new Request('http://localhost/x', { method: 'DELETE' }), ctx(session.id));
    expect(getPtySession(session.id)).toBeUndefined();
  });
});
