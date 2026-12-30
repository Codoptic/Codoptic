import { describe, expect, it } from 'vitest';
import { openFrameLink, type ChannelLike } from './framePort';

/** A channel the test controls: what the host posts into the frame, and what the frame sends back. */
function fakeChannel() {
  const sent: unknown[] = [];
  const port1: { onmessage: ((e: { data: unknown }) => void) | null; postMessage: (m: unknown) => void } = { onmessage: null, postMessage: (m) => sent.push(m) };
  const channel: ChannelLike = { port1: port1 as unknown as MessagePort, port2: {} as MessagePort };
  return { channel, sent, reply: (data: unknown) => port1.onmessage?.({ data }) };
}

function fakeFrame() {
  const posted: Array<{ message: unknown; transfer: unknown[] }> = [];
  let onLoad: (() => void) | null = null;
  const frame = {
    contentWindow: { postMessage: (message: unknown, _origin: string, transfer: unknown[]) => posted.push({ message, transfer }) },
    addEventListener: (_type: string, fn: () => void) => (onLoad = fn),
    removeEventListener: () => (onLoad = null),
  } as unknown as HTMLIFrameElement;
  return { frame, posted, load: () => onLoad?.() };
}

describe('openFrameLink', () => {
  it('hands the frame one port after it loads, and asks it to start', () => {
    const f = fakeFrame();
    const c = fakeChannel();
    openFrameLink(f.frame, () => {}, () => c.channel);
    f.load();
    expect(f.posted).toHaveLength(1);
    expect(f.posted[0]!.message).toEqual({ v: 1, type: 'init' });
    expect(f.posted[0]!.transfer).toHaveLength(1);
  });

  it('resolves a hit test with the element the frame reports for the same sequence number', async () => {
    const f = fakeFrame();
    const c = fakeChannel();
    const link = openFrameLink(f.frame, () => {}, () => c.channel);
    f.load();
    const hit = link.hitTest(10, 20);
    const sent = c.sent[0] as { type: string; seq: number; x: number; y: number };
    expect(sent).toEqual({ v: 1, type: 'point', seq: sent.seq, x: 10, y: 20 });
    c.reply({ v: 1, type: 'under', seq: sent.seq, id: 'title' });
    await expect(hit).resolves.toBe('title');
  });

  it('resolves a hit test as nothing when the frame does not answer in time', async () => {
    const f = fakeFrame();
    const c = fakeChannel();
    const link = openFrameLink(f.frame, () => {}, () => c.channel, 20);
    f.load();
    await expect(link.hitTest(1, 1)).resolves.toBeNull();
  });

  it('passes on the frame messages it accepts and drops the rest', () => {
    const f = fakeFrame();
    const c = fakeChannel();
    const seen: string[] = [];
    openFrameLink(f.frame, (m) => seen.push(m.type), () => c.channel);
    f.load();
    c.reply({ v: 1, type: 'boxes', board: 'b1', revision: 2, boxes: {} });
    c.reply({ v: 1, type: 'evil', payload: '<script>' });
    c.reply('not an object');
    expect(seen).toEqual(['boxes']);
  });

  it('sends only messages the host is allowed to send', () => {
    const f = fakeFrame();
    const c = fakeChannel();
    const link = openFrameLink(f.frame, () => {}, () => c.channel);
    f.load();
    link.send({ v: 1, type: 'set', id: 'title', style: { transform: 'translate(4px, 0px)' } });
    link.send({ v: 1, type: 'set', id: 'title', style: { 'background-image': 'url(https://x)' } } as never);
    expect(c.sent).toHaveLength(1);
  });
});
