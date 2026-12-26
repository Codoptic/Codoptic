// @vitest-environment node
import { expect, it, vi } from 'vitest';

const signals = vi.hoisted(() => new Set<() => void>());
const seen = vi.hoisted(() => ({ runs: 0, record: null as object | null }));
vi.mock('@/lib/code-space/runtime', () => ({ getEventStore: () => ({ subscribe: () => () => undefined, list: async () => [] }) }));
vi.mock('@/lib/code-space/runtime/runSignals', () => ({ onRunSignal: (listen: () => void) => (signals.add(listen), () => signals.delete(listen)) }));
vi.mock('@/lib/code-space/runtime/runIndex', () => ({ readRunRecord: async () => seen.record }));
vi.mock('@/lib/remote/gate', () => ({ phoneCaller: () => ({ phoneId: 'p' }), notThePhone: () => new Response(null, { status: 403 }) }));
vi.mock('@/lib/remote/inbox', () => ({ home: async () => ({ runs: Array(seen.runs).fill({ runId: 'r1' }), needs: [] }), isLive: () => true }));

import { GET } from '../route';

async function read(url: string, until: string, ms = 2_000): Promise<string> {
  const stop = new AbortController();
  const reader = (await GET(new Request(url, { signal: stop.signal }))).body!.getReader();
  const end = setTimeout(() => stop.abort(), ms);
  let text = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    text += new TextDecoder().decode(value);
    if (text.includes(until)) break;
  }
  clearTimeout(end);
  stop.abort();
  return text;
}

// 26 Dec 2026: the phone opened a run it had just started before its record was saved, was told it was missing, and showed no controls.
it('waits for the record of a run that has only just started, then sends the list with it', async () => {
  seen.runs = 0;
  seen.record = null;
  setTimeout(() => { seen.record = { request: 'Fix it', startedAt: 1 }; seen.runs = 1; }, 250);
  const text = await read('http://x/api/phone/stream?run=r1', '"runs":[{"runId":"r1"}]');
  expect(text).toContain('event: feed');
  expect(text).toContain('"runs":[{"runId":"r1"}]');
  expect(text).not.toContain('event: missing');
});

it('sends the list again when the record was saved just after the list was read', async () => {
  seen.runs = 0;
  seen.record = { request: 'Fix it', startedAt: 1 };
  setTimeout(() => { seen.runs = 1; }, 50);
  expect(await read('http://x/api/phone/stream?run=r1', '"runs":[{"runId":"r1"}]')).toContain('"runs":[{"runId":"r1"}]');
});

it('says so when there is no such run', async () => {
  seen.record = null;
  expect(await read('http://x/api/phone/stream?run=gone', 'event: missing', 4_500)).toContain('event: missing');
});

it('sends the list while a run is busy, not only once it goes quiet', async () => {
  seen.runs = 1;
  const busy = setInterval(() => signals.forEach((listen) => listen()), 40);
  // The first list is sent on opening; the second only comes from the signals.
  const stop = new AbortController();
  const reader = (await GET(new Request('http://x/api/phone/stream', { signal: stop.signal }))).body!.getReader();
  let text = '';
  const end = setTimeout(() => stop.abort(), 1_500);
  for (;;) {
    const { value, done } = await reader.read();
    if (done || text.split('event: home').length > 2) break;
    text += new TextDecoder().decode(value);
  }
  clearInterval(busy);
  clearTimeout(end);
  stop.abort();
  expect(text.split('event: home').length).toBeGreaterThan(2);
});
