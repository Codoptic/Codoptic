// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listPtySessions, disposePtySession } from '@/lib/code-space/runtime/ptySessionManager';
import { gateValue, GATE_HEADER, PHONE_HEADER } from '@/lib/remote/gate';
import { createPtySession } from '@/lib/code-space/runtime/ptySessionManager';
import { GET, POST } from '../route';
import { POST as input } from '../[id]/input/route';
import { POST as close } from '../[id]/close/route';
import { GET as stream } from '../[id]/stream/route';

const ROOT = '/tmp/codoptic-terminal-route-test';

vi.mock('@/lib/remote/actions', () => ({
  once: (_key: string, action: () => Promise<unknown>) => action(),
  projectOf: async (id: string) => (id === 'demo' ? { id: 'demo', name: 'Demo', folder: ROOT, root: ROOT } : null),
}));

const phone = (phoneId: string, body?: unknown, url = 'http://localhost/api/phone/terminal') =>
  new Request(url, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { [GATE_HEADER]: gateValue(), [PHONE_HEADER]: phoneId, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const REQUEST = 'request-0001';

afterEach(() => {
  for (const session of listPtySessions()) disposePtySession(session.id);
});

describe('phone terminal routes', () => {
  it('refuses a caller that is not the paired phone', async () => {
    const response = await GET(new Request(`http://localhost/api/phone/terminal?project=demo`));
    expect(response.status).toBe(403);
    expect((await POST(new Request('http://localhost/api/phone/terminal', { method: 'POST', body: '{}' }))).status).toBe(403);
  });

  it('opens a terminal for the phone and lists it only to that phone', async () => {
    const opened = await POST(phone('phone-a', { requestId: REQUEST, project: 'demo' }));
    expect(opened.status).toBe(200);
    const { terminal } = await opened.json();
    const mine = await (await GET(phone('phone-a', undefined, 'http://localhost/api/phone/terminal?project=demo'))).json();
    expect(mine.terminals.map((item: { id: string }) => item.id)).toEqual([terminal.id]);
    const theirs = await (await GET(phone('phone-b', undefined, 'http://localhost/api/phone/terminal?project=demo'))).json();
    expect(theirs.terminals).toEqual([]);
  });

  it('says so for a project that is not on this Mac', async () => {
    const response = await GET(phone('phone-a', undefined, 'http://localhost/api/phone/terminal?project=nope'));
    expect(response.status).toBe(404);
  });

  it('refuses an agent or laptop terminal on every per-terminal address', async () => {
    const agent = createPtySession(ROOT, 80, 24, 'run-1');
    const bodies = [{ data: 'x', seq: 1 }];
    expect((await input(phone('phone-a', bodies[0]), ctx(agent.id))).status).toBe(404);
    expect((await close(phone('phone-a', { requestId: REQUEST }), ctx(agent.id))).status).toBe(404);
    expect((await stream(phone('phone-a', undefined, 'http://localhost/x'), ctx(agent.id))).status).toBe(404);
    expect(listPtySessions().some((session) => session.id === agent.id)).toBe(true);
  });

  it('answers a typed number once, and a repeat with the same answer', async () => {
    const opened = await (await POST(phone('phone-a', { requestId: 'request-0002', project: 'demo' }))).json();
    const id = opened.terminal.id as string;
    expect((await input(phone('phone-a', { data: 'echo hi\n', seq: 1 }), ctx(id))).status).toBe(200);
    expect((await input(phone('phone-a', { data: 'echo hi\n', seq: 1 }), ctx(id))).status).toBe(200);
    expect((await input(phone('phone-a', { data: 'skip\n', seq: 5 }), ctx(id))).status).toBe(409);
  });
});
