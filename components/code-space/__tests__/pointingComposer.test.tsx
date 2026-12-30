/** The composer's part of "Point at the preview": the chips, their notice, and that Send carries the chips to the model. */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PointingButton, PointingTray, usePointingDraft } from '../pointing/PointingComposer';
import type { Pointed } from '@/lib/code-space/pointing/format';

let container: HTMLDivElement | null = null;
let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  container = null;
  root = null;
});
function mount(node: React.ReactElement) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root?.render(node));
  return container;
}

const CHIP: Pointed = {
  id: 'p1', note: 'make this bigger', tag: 'button', role: 'button', name: 'Save', text: 'Save', selector: '#save', selectorKind: 'id',
  box: { x: 1, y: 2, width: 3, height: 4 }, styles: {}, url: 'http://localhost:5173/', title: '', source: null,
  picture: { mediaType: 'image/jpeg', data: '/9j/AA==' },
};

describe('PointingButton', () => {
  it('is a small button named for what it does, and starts pointing when pressed', () => {
    const onStart = vi.fn();
    const el = mount(<PointingButton pointing={false} disabled={false} onStart={onStart} onStop={() => undefined} />);
    const button = el.querySelector('button[aria-label="Point at the preview"]') as HTMLButtonElement;
    expect(button).not.toBeNull();
    act(() => button.click());
    expect(onStart).toHaveBeenCalledTimes(1);
  });
});

describe('PointingTray', () => {
  it('shows each chip with its element name and note, and removes one when asked', () => {
    const onRemove = vi.fn();
    const el = mount(<PointingTray items={[CHIP]} notice={null} onRemove={onRemove} onNote={() => undefined} />);
    expect(el.textContent).toContain('button “Save”');
    expect(el.textContent).toContain('make this bigger');
    const img = el.querySelector('img') as HTMLImageElement;
    expect(img.src).toContain('data:image/jpeg;base64,/9j/AA==');
    act(() => (el.querySelector('button[aria-label="Remove point: Save"]') as HTMLButtonElement).click());
    expect(onRemove).toHaveBeenCalledWith('p1');
  });

  it('says what to do in one line when no preview is shared', () => {
    const el = mount(<PointingTray items={[]} notice="Share the preview tab first. In your browser, open the tab, click the Codoptic button and choose Let Codoptic use this tab." onRemove={() => undefined} onNote={() => undefined} />);
    expect(el.querySelector('[role="status"]')?.textContent).toMatch(/Share the preview tab first/);
  });

  it('offers to open the app in one click when the offer is there, and the click reaches it', () => {
    const onOpen = vi.fn();
    const el = mount(<PointingTray items={[]} notice="Share the preview tab first." offer={{ label: 'Open the preview', onClick: onOpen }} onRemove={() => undefined} onNote={() => undefined} />);
    const button = [...el.querySelectorAll('button')].find((b) => b.textContent === 'Open the preview') as HTMLButtonElement;
    expect(button).toBeTruthy();
    act(() => button.click());
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('shows the offer without a notice, and nothing at all when there is neither', () => {
    const el = mount(<PointingTray items={[]} notice={null} offer={{ label: 'Open the preview', onClick: () => undefined }} onRemove={() => undefined} onNote={() => undefined} />);
    expect(el.textContent).toContain('Open the preview');
    act(() => root?.render(<PointingTray items={[]} notice={null} offer={null} onRemove={() => undefined} onNote={() => undefined} />));
    expect(container?.textContent).toBe('');
  });
});

describe('the picker ends with the composer', () => {
  /** A stand-in for the composer: the hook, and nothing else. */
  function Harness({ sessionId }: { sessionId: string }) {
    const draft = usePointingDraft(sessionId);
    return <button type="button" onClick={() => void draft.start()}>{draft.pointing ? 'pointing' : 'idle'}</button>;
  }
  const sent = (fetchMock: ReturnType<typeof vi.fn>) => fetchMock.mock.calls.map(([, init]) => JSON.parse(String((init as RequestInit).body)) as { do: string });
  const reply = (body: unknown) => ({ json: async () => body }) as Response;

  it('stops pointing when the composer is taken away, so the picker does not stay on the tab', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { do: string };
      if (body.do === 'tabs') return reply({ status: 'ok', tabs: [{ tabId: 7, local: true, host: 'localhost:5173' }] });
      if (body.do === 'start') return reply({ ok: true });
      return reply({ picks: [], next: 0, ended: null, active: false, notice: null });
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const el = mount(<Harness sessionId="s1" />);
      await act(async () => { (el.querySelector('button') as HTMLButtonElement).click(); await new Promise((r) => setTimeout(r, 0)); });
      expect(el.textContent).toBe('pointing');
      fetchMock.mockClear();
      act(() => root?.unmount());
      root = null;
      await new Promise((r) => setTimeout(r, 0));
      expect(sent(fetchMock)).toEqual([{ do: 'stop' }]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('ends pointing left running by a reload of this page, rather than leaving the picker on with nobody to take its picks', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { do: string };
      if (body.do === 'take') return reply({ picks: [], next: 0, ended: null, active: true, notice: null });
      return reply({});
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      sessionStorage.setItem('codoptic.pointing', '1');
      mount(<Harness sessionId="s2" />);
      await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
      expect(sent(fetchMock)).toEqual([{ do: 'stop' }]);
      expect(sessionStorage.getItem('codoptic.pointing')).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('asks the server nothing on a page that was not pointing', async () => {
    const fetchMock = vi.fn(async () => reply({}));
    vi.stubGlobal('fetch', fetchMock);
    try {
      mount(<Harness sessionId="s3" />);
      await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('asks for the app of its own project folder, and says so when none is known', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { do: string };
      if (body.do === 'tabs') return reply({ status: 'noTab', message: 'Share the preview tab first.' });
      if (body.do === 'preview') return reply({ origin: 'http://127.0.0.1:4321' });
      return reply({});
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const el = mount(<ProjectHarness sessionId="s4" projectRoot="/projects/alpha" />);
      await act(async () => { (el.querySelector('button') as HTMLButtonElement).click(); await new Promise((r) => setTimeout(r, 0)); });
      expect(sent(fetchMock)).toContainEqual({ do: 'preview', projectRoot: '/projects/alpha' });
      expect(el.textContent).toContain('Open the preview');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('the notice about a frame from another site', () => {
  /** The hook and its tray, as the composer shows them. */
  function NoticeHarness({ sessionId }: { sessionId: string }) {
    const draft = usePointingDraft(sessionId, '/projects/alpha');
    return (
      <div>
        <button type="button" onClick={() => void draft.start()}>start</button>
        <PointingTray items={draft.items} notice={draft.notice} offer={draft.offer} onRemove={() => undefined} onNote={() => undefined} />
      </div>
    );
  }
  /** Tabs and a start succeed; the first poll reports the frame, and later polls answer with the given picks. */
  function pointingFetch(laterPicks: Pointed[]) {
    let takes = 0;
    let started = false;
    return vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { do: string };
      if (body.do === 'tabs') return reply({ status: 'ok', tabs: [{ tabId: 7, local: true, host: 'localhost:5173' }] });
      if (body.do === 'start') started = true;
      if (body.do === 'take') {
        // The first take on mount only asks whether pointing is on; the polls after the start are counted.
        if (!started) return reply({ picks: [], next: 0, ended: null, active: false, notice: null });
        takes += 1;
        return reply(takes === 1
          ? { picks: [], next: 0, ended: null, active: true, notice: 'otherSite' }
          : { picks: laterPicks, next: laterPicks.length, ended: null, active: true, notice: null });
      }
      return reply({ ok: true });
    });
  }

  it('goes away by itself after a few seconds, and is announced politely', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', pointingFetch([]));
    try {
      const el = mount(<NoticeHarness sessionId="s6" />);
      await act(async () => { (el.querySelector('button') as HTMLButtonElement).click(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(700); });
      const status = el.querySelector('[role="status"]');
      expect(status?.textContent).toMatch(/frame from another site/);
      expect(status?.getAttribute('aria-live')).toBe('polite');
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(el.querySelector('[role="status"]')).toBeNull();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('goes away on the next pick, as the person has carried on', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', pointingFetch([CHIP]));
    try {
      const el = mount(<NoticeHarness sessionId="s7" />);
      await act(async () => { (el.querySelector('button') as HTMLButtonElement).click(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(700); });
      expect(el.querySelector('[role="status"]')?.textContent).toMatch(/frame from another site/);
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      expect(el.querySelector('[role="status"]')).toBeNull();
      expect(el.textContent).toContain('make this bigger');
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});

/** The hook with the project folder of the composer, and the tray that shows the offer. */
function ProjectHarness({ sessionId, projectRoot }: { sessionId: string; projectRoot: string }) {
  const draft = usePointingDraft(sessionId, projectRoot);
  return (
    <div>
      <button type="button" onClick={() => void draft.start()}>start</button>
      <PointingTray items={draft.items} notice={draft.notice} offer={draft.offer} onRemove={() => undefined} onNote={() => undefined} />
    </div>
  );
}
const reply = (body: unknown) => ({ json: async () => body }) as Response;
