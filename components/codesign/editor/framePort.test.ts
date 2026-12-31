import { describe, expect, it } from 'vitest';
import { openFrameLink, type ChannelLike } from './framePort';

/** A channel the test controls: what the host posts into the frame, and what the frame sends back. */
function fakeChannel() {
  const sent: unknown[] = [];
  const port1 = { onmessage: null as ((e: { data: unknown }) => void) | null, postMessage: (m: unknown) => sent.push(m), close: () => {} };
  const channel: ChannelLike = { port1: port1 as unknown as MessagePort, port2: {} as MessagePort };
  return { channel, sent, reply: (data: unknown) => port1.onmessage?.({ data }) };
}

function fakeFrame() {
  const posted: Array<{ message: unknown; transfer: unknown[] }> = [];
  const frame = {
    contentWindow: { postMessage: (message: unknown, _origin: string, transfer: unknown[]) => posted.push({ message, transfer }) },
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as HTMLIFrameElement;
  return { frame, posted };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('openFrameLink', () => {
  it('offers the frame one port to start from, with the other end transferred', () => {
    const f = fakeFrame();
    openFrameLink(f.frame, () => {}, () => fakeChannel().channel, 400, 10_000);
    expect(f.posted).toHaveLength(1);
    expect(f.posted[0]!.message).toEqual({ v: 1, type: 'init' });
    expect(f.posted[0]!.transfer).toHaveLength(1);
  });

  it('keeps offering a port until the frame answers ready, because the frame may not be listening yet', async () => {
    const f = fakeFrame();
    const link = openFrameLink(f.frame, () => {}, () => fakeChannel().channel, 400, 5);
    await wait(40);
    expect(f.posted.length).toBeGreaterThan(2);
    expect(link.ready).toBe(false);
    link.dispose();
  });

  it('resolves a hit test with the element the frame reports for the same sequence number', async () => {
    const f = fakeFrame();
    const c = fakeChannel();
    const link = openFrameLink(f.frame, () => {}, () => c.channel, 400, 10_000);
    c.reply({ v: 1, type: 'ready' });
    expect(link.ready).toBe(true);
    const hit = link.hitTest(10, 20);
    const sent = c.sent[0] as { type: string; seq: number; x: number; y: number };
    expect(sent).toEqual({ v: 1, type: 'point', seq: sent.seq, x: 10, y: 20 });
    c.reply({ v: 1, type: 'under', seq: sent.seq, id: 'title' });
    await expect(hit).resolves.toBe('title');
  });

  it('resolves a caret request with the character offset the frame reports for the same sequence number', async () => {
    const f = fakeFrame();
    const c = fakeChannel();
    const link = openFrameLink(f.frame, () => {}, () => c.channel, 400, 10_000);
    c.reply({ v: 1, type: 'ready' });
    const caret = link.caretAt('title', 10, 20);
    const sent = c.sent[0] as { type: string; seq: number; id: string; x: number; y: number };
    expect(sent).toEqual({ v: 1, type: 'caret', seq: sent.seq, id: 'title', x: 10, y: 20 });
    c.reply({ v: 1, type: 'at', seq: sent.seq, offset: 5 });
    await expect(caret).resolves.toBe(5);
  });

  it('resolves a hit test as nothing when the frame does not answer in time', async () => {
    const f = fakeFrame();
    const c = fakeChannel();
    const link = openFrameLink(f.frame, () => {}, () => c.channel, 20, 10_000);
    c.reply({ v: 1, type: 'ready' });
    await expect(link.hitTest(1, 1)).resolves.toBeNull();
  });

  it('passes on the frame messages it accepts and drops the rest', () => {
    const f = fakeFrame();
    const c = fakeChannel();
    const seen: string[] = [];
    openFrameLink(f.frame, (m) => seen.push(m.type), () => c.channel, 400, 10_000);
    c.reply({ v: 1, type: 'ready' });
    c.reply({ v: 1, type: 'boxes', board: 'b1', revision: 2, boxes: {} });
    c.reply({ v: 1, type: 'evil', payload: '<script>' });
    c.reply('not an object');
    expect(seen).toEqual(['boxes']);
  });

  it('sends only messages the host is allowed to send', () => {
    const f = fakeFrame();
    const c = fakeChannel();
    const link = openFrameLink(f.frame, () => {}, () => c.channel, 400, 10_000);
    c.reply({ v: 1, type: 'ready' });
    expect(link.send({ v: 1, type: 'set', id: 'title', style: { transform: 'translate(4px, 0px)' } })).toBe(true);
    expect(link.send({ v: 1, type: 'set', id: 'title', style: { 'background-image': 'url(https://x)' } } as never)).toBe(false);
    expect(c.sent).toHaveLength(1);
  });

  it('offers a new port when the frame reloads, and forgets the port of the old page', () => {
    const f = fakeFrame();
    const listeners: Array<() => void> = [];
    (f.frame as unknown as { addEventListener: (t: string, fn: () => void) => void }).addEventListener = (_t, fn) => listeners.push(fn);
    const first = fakeChannel();
    const second = fakeChannel();
    const channels = [first, second];
    const link = openFrameLink(f.frame, () => {}, () => channels.shift()!.channel, 400, 10_000);
    first.reply({ v: 1, type: 'ready' });
    expect(link.ready).toBe(true);
    listeners.forEach((fn) => fn());
    expect(link.ready).toBe(false);
    expect(f.posted.length).toBe(2);
    second.reply({ v: 1, type: 'ready' });
    expect(link.ready).toBe(true);
  });
});
