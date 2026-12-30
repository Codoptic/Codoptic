import { describe, expect, it } from 'vitest';
import * as root from '@/app/api/codesign/route';
import * as one from '@/app/api/codesign/[id]/route';
import * as change from '@/app/api/codesign/[id]/change/route';
import * as undo from '@/app/api/codesign/[id]/undo/route';
import * as history from '@/app/api/codesign/[id]/history/route';
import * as events from '@/app/api/codesign/[id]/events/route';
import * as assets from '@/app/api/codesign/[id]/assets/route';
import * as asset from '@/app/api/codesign/[id]/assets/[assetId]/route';

const json = (body: unknown) => new Request('http://localhost/api/codesign', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const params = (id: string) => ({ params: Promise.resolve({ id }) });

async function newDesign(): Promise<string> {
  const res = await root.POST(json({ title: 'Route test', kind: 'screen' }));
  expect(res.status).toBe(201);
  return ((await res.json()) as { design: { id: string } }).design.id;
}

describe('the Codesign API', () => {
  it('creates, reads and lists a design', async () => {
    const id = await newDesign();
    const read = await one.GET(new Request('http://localhost/x'), params(id));
    expect(read.status).toBe(200);
    expect(((await read.json()) as { design: { boards: unknown[] } }).design.boards).toHaveLength(1);
    const list = (await (await root.GET()).json()) as { designs: Array<{ id: string }> };
    expect(list.designs.some((d) => d.id === id)).toBe(true);
  });

  it('refuses a body with an unknown field, with a plain reason', async () => {
    const res = await root.POST(json({ title: 'x', surprise: true }));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBeTruthy();
  });

  it('applies a change, refuses a stale one with 409 and the present design, and undoes', async () => {
    const id = await newDesign();
    const first = { base: 0, by: 'person', requestId: 'r1', ops: [{ op: 'text', board: 'board-1', id: 'root', text: 'Hello' }] };
    const ok = await change.POST(json(first), params(id));
    expect(ok.status).toBe(200);
    const stale = await change.POST(json({ base: 0, by: 'agent', requestId: 'r2', ops: [{ op: 'text', board: 'board-1', id: 'root', text: 'Other' }] }), params(id));
    expect(stale.status).toBe(409);
    const body = (await stale.json()) as { why: string; design: { boards: Array<{ root: { children: unknown[] } }> } };
    expect(body.why).toBe('stale');
    expect(body.design.boards[0]!.root.children).toEqual([{ text: 'Hello' }]);
    const took = await undo.POST(json({ who: 'person' }), params(id));
    expect(took.status).toBe(200);
    const hist = (await (await history.GET(new Request('http://localhost/x?since=0'), params(id))).json()) as { entries: Array<{ label: string }> };
    expect(hist.entries.length).toBe(2);
  });

  it('a malformed operation is refused with a reason, not a crash', async () => {
    const id = await newDesign();
    const res = await change.POST(json({ base: 0, by: 'person', requestId: 'bad', ops: [{ op: 'style', board: 'board-1', id: 'root' }] }), params(id));
    expect([409, 422]).toContain(res.status);
  });

  it('a missing design is 404', async () => {
    const res = await one.GET(new Request('http://localhost/x'), params('0123456789abcdef'));
    expect(res.status).toBe(404);
  });

  it('streams changes as events, replaying from a revision', async () => {
    const id = await newDesign();
    await change.POST(json({ base: 0, by: 'person', requestId: 's1', ops: [{ op: 'title', title: 'Streamed' }] }), params(id));
    const res = await events.GET(new Request(`http://localhost/x?since=0`), params(id));
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const reader = res.body!.getReader();
    const { value } = await reader.read();
    const text = new TextDecoder().decode(value);
    expect(text).toContain('event: change');
    expect(text).toContain('"label"');
    await reader.cancel();
  });

  it('stores a picture by its bytes, and serves it with safe headers', async () => {
    const id = await newDesign();
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('body')]);
    const up = await assets.POST(new Request('http://localhost/x', { method: 'POST', headers: { 'x-file-name': 'logo.png' }, body: png }), params(id));
    expect(up.status).toBe(201);
    const { assetId } = (await up.json()) as { assetId: string };
    const got = await asset.GET(new Request('http://localhost/x'), { params: Promise.resolve({ id, assetId }) });
    expect(got.headers.get('content-type')).toBe('image/png');
    expect(got.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(got.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('refuses a file that is not a picture, font or video', async () => {
    const id = await newDesign();
    const up = await assets.POST(new Request('http://localhost/x', { method: 'POST', body: Buffer.from('<html>no</html>') }), params(id));
    expect(up.status).toBe(415);
  });
});
