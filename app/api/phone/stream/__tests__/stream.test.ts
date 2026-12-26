// @vitest-environment node
import { expect, it, vi } from 'vitest';

const signals = vi.hoisted(() => new Set<() => void>());
const seen = vi.hoisted(() => ({ runs: 0 }));
vi.mock('@/lib/code-space/runtime', () => ({ getEventStore: () => ({}) }));
vi.mock('@/lib/code-space/runtime/runSignals', () => ({ onRunSignal: (listen: () => void) => (signals.add(listen), () => signals.delete(listen)) }));
vi.mock('@/lib/remote/gate', () => ({ phoneCaller: () => ({ phoneId: 'p' }), notThePhone: () => new Response(null, { status: 403 }) }));
vi.mock('@/lib/remote/inbox', () => ({ home: async () => ({ runs: Array(seen.runs).fill({}), needs: [] }), isLive: () => true }));

import { GET } from '../route';

// 26 Dec 2026: a run just started from the phone never went quiet, so the list with it was never sent and its screen had no controls.
it('sends the list while a run is busy, not only once it goes quiet', async () => {
  const stop = new AbortController();
  const reader = (await GET(new Request('http://x/api/phone/stream', { signal: stop.signal }))).body!.getReader();
  seen.runs = 1;
  const busy = setInterval(() => signals.forEach((listen) => listen()), 40);
  let text = '';
  const until = Date.now() + 1_500;
  while (Date.now() < until && !text.includes('"runs":[{}]')) text += new TextDecoder().decode((await reader.read()).value);
  clearInterval(busy);
  stop.abort();
  expect(text).toContain('"runs":[{}]');
});
