import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ResearchRecord } from '@/lib/research/types';
import { checkLine, ReportView } from '../ReportView';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));

let root: Root | null = null;
let container: HTMLDivElement | null = null;

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.unstubAllGlobals();
});

function record(overrides: Partial<ResearchRecord> = {}): ResearchRecord {
  return {
    id: 'aaaaaaaaaaaa',
    question: 'How did latency change?',
    title: 'Latency',
    status: 'complete',
    stage: 'done',
    stopped: false,
    createdAt: 1,
    updatedAt: 1,
    pid: 1,
    outOfScope: [],
    lanes: [{ id: 'L1', question: 'Lane one', settles: 's', firstQueries: [], origin: 'plan', state: 'done', pagesRead: 1, rounds: 1 }],
    sources: [
      { n: 1, kind: 'web', title: '<img src=x onerror=alert(1)>Report', address: 'https://a.test/report', date: '2026-03-02', status: 'read', passages: 'Latency fell 40%.', lanes: ['L1'] },
    ],
    findings: [{ id: 'F1', lane: 'L1', statement: 'Latency fell 40%.', quote: 'Latency fell 40% after the change', source: 1 }],
    claims: [{ id: 'c1', text: 'Latency fell 40% after the change [1].', citations: [1], findings: ['F1'], status: 'supported', inBody: true }],
    check: { checked: 1, supported: 1, partly: 0, repaired: 0, notSupported: 0, contradicted: 0, removed: 0, uncited: 0 },
    markdown: '# Latency\n\n## Result\nLatency fell 40% after the change [1].\n\n## Sources\n1. Report',
    markedMarkdown: '# Latency\n\n## Result\nLatency fell 40% after the change [1]. {{claim:c1}}\n\n## Sources\n1. Report',
    timings: {},
    ...overrides,
  };
}

function render(r: ResearchRecord): HTMLDivElement {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root?.render(<ReportView initial={r} />));
  return container;
}

const buttonNamed = (el: HTMLElement, name: string) => Array.from(el.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.getAttribute('aria-label') === name || b.textContent?.trim() === name);

describe('ReportView', () => {
  it('says how many statements were confirmed, leaves confirmed ones unmarked, and opens the quote behind a citation', () => {
    const el = render(record());
    expect(el.textContent).toContain('Latency fell 40% after the change');
    expect(el.textContent).toContain('1 of 1 statements confirmed by their source.');
    expect(el.querySelector('[aria-label*="see the evidence"]')).toBeNull();
    const doubted = render(record({ claims: [{ id: 'c1', text: 'x [F1].', citations: [1], findings: ['F1'], status: 'partly', inBody: true }] }));
    expect(doubted.querySelector('[aria-label="Partly: see the evidence"]')).not.toBeNull();
    const citation = buttonNamed(el, 'Source 1');
    expect(citation).toBeTruthy();
    act(() => citation?.click());
    expect(el.textContent).toContain('Quoted in the report');
    expect(el.textContent).toContain('“Latency fell 40% after the change”');
    const close = buttonNamed(el, 'Close');
    expect(close).toBeTruthy();
    expect(close?.textContent?.trim()).toBe('');
  });

  it('offers copy, download, print and a follow-up once the report is done, and no stop', () => {
    const el = render(record());
    expect(buttonNamed(el, 'Copy Markdown')).toBeTruthy();
    expect(buttonNamed(el, 'Download Markdown')).toBeTruthy();
    expect(buttonNamed(el, 'Print')).toBeTruthy();
    expect(buttonNamed(el, 'Ask a follow-up')).toBeTruthy();
    expect(buttonNamed(el, 'Stop and keep what is found')).toBeUndefined();
  });

  it('renders a research report title and its question as markdown', () => {
    const el = render(record({
      title: 'How **latency** changed',
      question: 'How did **latency** change in production?',
    }));
    expect([...el.querySelectorAll('header strong')].map((node) => node.textContent)).toEqual(['latency', 'latency']);
    expect(el.querySelector('h1')?.textContent).toContain('How latency changed');
    expect(el.textContent).not.toContain('**latency**');
  });

  it('renders a research question and its note as markdown', () => {
    const el = render(record({
      status: 'running',
      stage: 'researching',
      markdown: '',
      markedMarkdown: '',
      claims: [],
      check: null,
      lanes: [{ id: 'L1', question: 'How did **latency** change?', settles: 's', firstQueries: [], origin: 'plan', state: 'running', pagesRead: 1, rounds: 1, note: 'Waiting on a **blocked** page.' }],
    }));
    expect([...el.querySelectorAll('strong')].map((node) => node.textContent)).toEqual(['latency', 'blocked']);
    expect(el.textContent).not.toContain('**latency**');
    expect(el.textContent).not.toContain('**blocked**');
  });

  it('offers stop and add a question while a run is going', () => {
    const el = render(record({ status: 'running', stage: 'researching', markdown: '', markedMarkdown: '', claims: [], check: null }));
    expect(buttonNamed(el, 'Stop and keep what is found')).toBeTruthy();
    expect(buttonNamed(el, 'Add a question')).toBeTruthy();
    expect(buttonNamed(el, 'Ask a follow-up')).toBeUndefined();
    expect(el.textContent).toContain('Reading sources');
  });

  it('says the model is taking a while after 45 seconds with no new research progress', async () => {
    const running = record({ status: 'running', stage: 'researching', markdown: '', markedMarkdown: '', claims: [], check: null });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ record: running, running: true }), { status: 200 })));
    vi.useFakeTimers();
    try {
      const el = render(running);
      expect(el.textContent).toContain('Reading sources');
      expect(el.textContent).not.toContain('taking a while');
      await act(async () => { await vi.advanceTimersByTimeAsync(45_100); });
      expect(el.textContent).toContain('The model is taking a while');
      expect(buttonNamed(el, 'Stop and keep what is found')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('says when only the start of a page was read', () => {
    const el = render(record({ sources: [{ n: 1, kind: 'web', title: 'Long report', address: 'https://a.test/long', date: '2026-03-02', status: 'read', passages: 'Latency fell 40%.', lanes: ['L1'], truncated: true }] }));
    expect(el.textContent).toMatch(/cut short|only the start/i);
    act(() => buttonNamed(el, 'Source 1')?.click());
    expect(el.textContent).toMatch(/cut short|only the start/i);
  });

  it('shows a source title as text, never as markup', () => {
    const el = render(record());
    expect(el.querySelector('img')).toBeNull();
    expect(el.textContent).toContain('<img src=x onerror=alert(1)>Report');
  });

  it('shows a source address that is not http or https as text, never as a link', () => {
    const el = render(record({ sources: [{ n: 1, kind: 'web', title: 'Hostile', address: 'javascript:alert(document.cookie)', date: null, status: 'read', passages: 'Latency fell 40%.', lanes: ['L1'] }] }));
    act(() => buttonNamed(el, 'Source 1')?.click());
    expect(el.textContent).toContain('javascript:alert(document.cookie)');
    expect(el.querySelectorAll('a[href^="javascript" i]')).toHaveLength(0);
  });

  it('renders an opened claim and its note as markdown', () => {
    const el = render(record({
      claims: [{ id: 'c1', text: 'Latency fell **40%** after the change [1].', citations: [1], findings: ['F1'], status: 'partly', inBody: true, note: 'The source says **about** 40%.' }],
      markdown: '# Latency\n\n## Result\nLatency fell **40%** after the change [1].\n\n## Sources\n1. Report',
      markedMarkdown: '# Latency\n\n## Result\nLatency fell **40%** after the change [1]. {{claim:c1}}\n\n## Sources\n1. Report',
    }));
    act(() => el.querySelector<HTMLButtonElement>('[aria-label="Partly: see the evidence"]')?.click());
    const claim = el.querySelector('[aria-label="Claim"]');
    expect([...claim!.querySelectorAll('strong')].map((node) => node.textContent)).toEqual(['40%', 'about']);
    expect(claim!.textContent).not.toContain('**40%**');
    expect(claim!.textContent).not.toContain('**about**');
  });

  it('marks a removed claim under the sections, with its reason', () => {
    const removed = record({
      claims: [
        { id: 'c1', text: 'Latency fell 40% after the change [1].', citations: [1], findings: ['F1'], status: 'supported', inBody: true },
        { id: 'c2', text: 'Latency fell 45% after the change [1].', citations: [1], findings: ['F1'], status: 'not_supported', inBody: false, note: 'The figure 45 is not in the cited passage.' },
      ],
      markdown: '# Latency\n\n## Could not confirm\n- Latency fell 45% after the change [1]. (The figure 45 is not in the cited passage.)',
      markedMarkdown: '# Latency\n\n## Could not confirm\n- Latency fell 45% after the change [1]. (The figure 45 is not in the cited passage.)',
    });
    const el = render(removed);
    expect(el.textContent).toContain('Could not confirm');
    expect(el.textContent).toContain('The figure 45 is not in the cited passage.');
  });

  it('shows a failed follow-up as an alert in the danger tone, not as a grey status note', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'Stopped: the research server is not running.' }, { status: 500 })));
    const el = render(record());
    const ask = buttonNamed(el, 'Ask a follow-up');
    act(() => ask?.click());
    const input = el.querySelector<HTMLInputElement>('#research-draft')!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(input, 'Why did it fall?');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      el.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await new Promise((done) => setTimeout(done, 0));
    });
    const alert = el.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('the research server is not running');
    expect(alert?.className).toContain('text-danger');
    vi.unstubAllGlobals();
  });
});

describe('check line', () => {
  it('names sentences that no finding backs', () => {
    const line = checkLine({ checked: 2, supported: 2, partly: 0, repaired: 0, notSupported: 0, contradicted: 0, removed: 0, uncited: 1 });
    expect(line).toBe('2 of 2 statements confirmed by their source. 1 not sourced.');
  });
});

describe('ReportView delete', () => {
  it('offers Delete report on a finished report, and asks once before it deletes anything', () => {
    const ask = vi.fn(() => false);
    window.confirm = ask;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'));
    const el = render(record());
    const button = buttonNamed(el, 'Delete report');
    expect(button).toBeTruthy();
    act(() => button!.click());
    expect(ask).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === 'DELETE')).toBe(false);
    fetchSpy.mockRestore();
  });
});

describe('report title', () => {
  it('is inline words inside the h1, with no block markup nested in the heading', () => {
    const el = render(record({ title: '# Latency **fast** report', question: 'How fast?' }));
    const heading = el.querySelector('h1');
    expect(heading?.textContent).toBe('Latency fast report');
    expect(heading?.querySelectorAll('article, div, p, h1, h2, ul, ol, pre').length).toBe(0);
    expect(heading?.querySelector('strong')?.textContent).toBe('fast');
  });
});
