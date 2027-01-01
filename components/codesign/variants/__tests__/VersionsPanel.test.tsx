import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VersionsPanel } from '../VersionsPanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const boards = [
  { id: 'b1', name: 'Home', w: 400, h: 300 },
  { id: 'b2', name: 'Login', w: 400, h: 300 },
];
let host: HTMLDivElement;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
});
afterEach(() => {
  host.remove();
  vi.unstubAllGlobals();
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** A fetch stand-in that answers each method from a function and records every call. */
function stubFetch(answers: { get?: () => Response; post?: (body: Record<string, unknown>) => Response }) {
  const calls: Array<{ method: string; body?: Record<string, unknown> }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
      calls.push({ method, body });
      if (method === 'GET') return answers.get?.() ?? json({ job: null, running: false });
      return answers.post?.(body ?? {}) ?? json({});
    }),
  );
  return calls;
}

async function mount(props: Partial<Parameters<typeof VersionsPanel>[0]> = {}) {
  const onClose = vi.fn();
  const root = createRoot(host);
  await act(async () => root.render(<VersionsPanel designId="0123456789abcdef" boards={boards} currentBoardId="b1" onClose={onClose} {...props} />));
  return { root, onClose };
}
const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === label) as HTMLButtonElement | undefined;
async function typeRequest(text: string) {
  const area = host.querySelector('textarea') as HTMLTextAreaElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, text);
    area.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const job = (state: string, versions: Array<{ n: number; name: string; status: string }>) => ({
  id: 'aaaaaaaaaaaa',
  designId: '0123456789abcdef',
  baseRevision: 0,
  request: 'A page',
  state,
  createdAt: 0,
  versions,
});

describe('the versions panel', () => {
  it('says what it will make, with Stop any time, and asks for a request before it starts', async () => {
    stubFetch({});
    const { root } = await mount();
    expect(host.textContent).toContain('3 versions, Stop any time');
    await act(async () => button('Choose directions')!.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('Say what to make, then try again.');
    await act(async () => root.unmount());
  });

  it('names the directions first, lets the person change one, and starts three versions for this screen with the names', async () => {
    const calls = stubFetch({
      post: (body) =>
        body.action === 'directions'
          ? json({ names: ['Calm and wide', 'Bold type', 'Picture first'], source: 'model' })
          : json({ job: job('running', [{ n: 1, name: 'Soft paper', status: 'running' }]), running: true }, 202),
    });
    const { root } = await mount();
    await typeRequest('A page');
    await act(async () => button('Choose directions')!.click());
    expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({ action: 'directions', message: 'A page', count: 3, boardId: 'b1' });
    const first = host.querySelector('[aria-label="Directions"] input') as HTMLInputElement;
    expect(first.value).toBe('Calm and wide');
    await act(async () => {
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setValue.call(first, 'Soft paper');
      first.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => button('Make 3 versions')!.click());
    const post = calls.filter((c) => c.method === 'POST')[1]!;
    expect(post.body).toMatchObject({ action: 'start', message: 'A page', count: 3, boardId: 'b1', names: ['Soft paper', 'Bold type', 'Picture first'] });
    expect(host.textContent).toContain('Soft paper');
    await act(async () => root.unmount());
  });

  it('a paid model asks first, and starts only when the person says yes', async () => {
    const calls = stubFetch({
      post: (body) => {
        if (body.action === 'directions') return json({ names: ['Calm and wide', 'Bold type', 'Picture first'], source: 'fixed' });
        if (body.paidYes) return json({ job: job('running', [{ n: 1, name: 'Calm and wide', status: 'running' }]), running: true }, 202);
        return json({ error: 'Make them?', needsYes: true, count: 3 }, 409);
      },
    });
    const { root } = await mount();
    await typeRequest('A page');
    await act(async () => button('Choose directions')!.click());
    await act(async () => button('Make 3 versions')!.click());
    expect(host.textContent).toContain('This uses a paid model');
    expect(calls.filter((c) => c.method === 'POST' && c.body?.action === 'start')).toHaveLength(1);
    expect(calls.filter((c) => c.method === 'POST' && c.body?.action === 'start').every((c) => !c.body?.paidYes)).toBe(true);
    await act(async () => button('Yes, make 3 versions')!.click());
    const starts = calls.filter((c) => c.method === 'POST' && c.body?.action === 'start');
    expect(starts).toHaveLength(2);
    expect(starts[1]!.body?.paidYes).toBe(true);
    await act(async () => root.unmount());
  });

  it('shows a refusal in plain words, and does not pretend a version started', async () => {
    stubFetch({ post: () => json({ error: 'Choose 2 to 6 versions.' }, 400) });
    const { root } = await mount();
    await typeRequest('A page');
    await act(async () => button('Choose directions')!.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('Choose 2 to 6 versions.');
    await act(async () => root.unmount());
  });

  it('reads the job again every two seconds only while versions are being made', async () => {
    vi.useFakeTimers();
    try {
      const idle = stubFetch({ get: () => json({ job: job('done', [{ n: 1, name: 'Bold type', status: 'done' }]), running: false }) });
      const { root } = await mount();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(idle.filter((c) => c.method === 'GET')).toHaveLength(1);
      await act(async () => root.unmount());

      const live = stubFetch({ get: () => json({ job: job('running', [{ n: 1, name: 'Bold type', status: 'running' }]), running: true }) });
      const again = await mount();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(live.filter((c) => c.method === 'GET').length).toBeGreaterThanOrEqual(4);
      await act(async () => again.root.unmount());
    } finally {
      vi.useRealTimers();
    }
  });

  it('Keep sends the version number, and tells the editor to read the design again', async () => {
    const calls = stubFetch({
      get: () => json({ job: job('done', [{ n: 1, name: 'Bold type', status: 'done' }]), running: false }),
      post: () => json({ revision: 1, job: job('kept', [{ n: 1, name: 'Bold type', status: 'done' }]) }),
    });
    const onKept = vi.fn();
    const { root } = await mount({ onKept });
    await act(async () => {});
    await act(async () => button('Keep Bold type')!.click());
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ action: 'keep', n: 1 });
    expect(onKept).toHaveBeenCalledTimes(1);
    await act(async () => root.unmount());
  });

  it('when the design changed, Keep says why and keeps nothing', async () => {
    stubFetch({
      get: () => json({ job: job('done', [{ n: 1, name: 'Bold type', status: 'done' }]), running: false }),
      post: () =>
        json(
          { error: 'The design changed after these versions were made, so Keep is refused and nothing was changed. Make the versions again to compare them with the design as it is now.' },
          409,
        ),
    });
    const onKept = vi.fn();
    const { root } = await mount({ onKept });
    await act(async () => {});
    await act(async () => button('Keep Bold type')!.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Keep is refused');
    expect(onKept).not.toHaveBeenCalled();
    await act(async () => root.unmount());
  });

  it('compares the present design first, in frames that cannot run script, one per finished version', async () => {
    stubFetch({
      get: () =>
        json({
          job: job('done', [
            { n: 1, name: 'Bold type', status: 'done' },
            { n: 2, name: 'Quiet grid', status: 'done' },
          ]),
          running: false,
        }),
    });
    const { root } = await mount();
    await act(async () => {});
    await act(async () => button('Compare')!.click());
    const frames = [...host.querySelectorAll('iframe')];
    expect(frames.map((f) => f.getAttribute('src'))).toEqual([
      '/api/codesign/0123456789abcdef/variants/0/board?board=b1',
      '/api/codesign/0123456789abcdef/variants/1/board?board=b1',
      '/api/codesign/0123456789abcdef/variants/2/board?board=b1',
    ]);
    expect(frames.every((f) => f.getAttribute('sandbox') === '')).toBe(true);
    await act(async () => root.unmount());
  });

  it('a stopped job with versions not yet made offers Go on, which asks the server to go on', async () => {
    const calls = stubFetch({
      get: () => json({ job: job('stopped', [{ n: 1, name: 'Bold type', status: 'done' }, { n: 2, name: 'Quiet grid', status: 'waiting' }]), running: false }),
      post: () => json({ job: job('running', [{ n: 1, name: 'Bold type', status: 'done' }, { n: 2, name: 'Quiet grid', status: 'running' }]), running: true }, 202),
    });
    const { root } = await mount();
    await act(async () => {});
    await act(async () => button('Go on')!.click());
    expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({ action: 'resume' });
    await act(async () => root.unmount());
  });

  it('Stop asks the server to stop, and Escape closes the panel', async () => {
    const calls = stubFetch({
      get: () => json({ job: job('running', [{ n: 1, name: 'Bold type', status: 'running' }]), running: true }),
      post: () => json({ stopped: true }),
    });
    const { root, onClose } = await mount();
    await act(async () => {});
    await act(async () => button('Stop')!.click());
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ action: 'stop' });
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(onClose).toHaveBeenCalled();
    await act(async () => root.unmount());
  });

  it('side by side for the whole design: the person steps through the screens with the buttons and the arrow keys, all columns together', async () => {
    const versions = [{ n: 1, name: 'Bold type', status: 'done' as const }, { n: 2, name: 'Calm', status: 'done' as const }];
    stubFetch({ get: () => json({ job: job('done', versions), running: false }) });
    const { root } = await mount({ currentBoardId: undefined });
    await act(async () => {});
    await act(async () => button('Compare')!.click());
    const frames = () => [...host.querySelectorAll('iframe')].map((f) => f.getAttribute('src'));
    expect(frames()).toHaveLength(3);
    expect(frames().every((src) => src?.includes('board=b1'))).toBe(true);
    expect(host.textContent).toContain('Home (1 of 2)');
    await act(async () => (host.querySelector('[aria-label="Next screen"]') as HTMLButtonElement).click());
    expect(host.textContent).toContain('Login (2 of 2)');
    expect(frames().every((src) => src?.includes('board=b2'))).toBe(true);
    expect(frames()).toHaveLength(3);
    const region = host.querySelector('[aria-label="Side by side"]')!.parentElement!;
    await act(async () => region.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })));
    expect(host.textContent).toContain('Home (1 of 2)');
    await act(async () => region.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
    expect(host.textContent).toContain('Login (2 of 2)');
    await act(async () => root.unmount());
  });

  it('Discard these and Make more ask the server to discard; Make more fills the request back in', async () => {
    const calls = stubFetch({
      get: () => json({ job: job('done', [{ n: 1, name: 'Bold type', status: 'failed' }]), running: false }),
      post: () => json({ discarded: 1 }),
    });
    const { root } = await mount();
    await act(async () => {});
    await act(async () => button('Make more')!.click());
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ action: 'discard' });
    const area = host.querySelector('textarea') as HTMLTextAreaElement;
    expect(area.value).toBe('A page');
    await act(async () => root.unmount());
  });
});
