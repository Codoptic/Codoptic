import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { BrowserEvidenceCard } from '../BrowserEvidenceCard';
import { runFeedEntryFromEvent } from '../agentRunFeed';
import type { AgentTimelineItem } from '../agentTimeline';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';

let container: HTMLDivElement | null = null;
let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  container = null;
  root = null;
});

function render(item: Extract<AgentTimelineItem, { kind: 'evidence' }>) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root?.render(<BrowserEvidenceCard item={item} />));
  return container;
}

const screenshotItem = (): Extract<AgentTimelineItem, { kind: 'evidence' }> => ({
  id: 'evidence:1',
  kind: 'evidence',
  title: 'Browser screenshot: Home',
  createdAt: 1,
  evidence: { kind: 'screenshot', runId: 'run-1', artifactId: 'artifact:1', url: 'http://localhost/', title: 'Home' },
});

describe('BrowserEvidenceCard screenshot', () => {
  it('opens the screenshot in a dialog, closes it on Escape and gives focus back to the thumbnail', () => {
    const host = render(screenshotItem());
    const trigger = host.querySelector('button[aria-label="Open screenshot: Browser screenshot: Home"]') as HTMLButtonElement;
    expect(trigger).not.toBeNull();
    act(() => trigger.click());

    const dialog = document.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog).not.toBeNull();
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.querySelector('img')?.getAttribute('src')).toBe('/api/code-space/runs/run-1/screenshots/artifact%3A1');
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Close');

    act(() => dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('says plainly when the stored screenshot can no longer be loaded', () => {
    const host = render(screenshotItem());
    const img = host.querySelector('img') as HTMLImageElement;
    act(() => img.dispatchEvent(new Event('error')));
    expect(host.textContent).toContain('This screenshot is no longer available.');
  });
});

describe('BrowserEvidenceCard console', () => {
  it('lists lines in a collapsed group with the level in words, and shows page text as text only', () => {
    const host = render({
      id: 'evidence:2',
      kind: 'evidence',
      title: 'Browser console: 2 lines',
      createdAt: 2,
      evidence: {
        kind: 'console',
        omitted: 3,
        lines: [
          { levelLabel: 'Error', text: '<img src=x onerror="alert(1)">' },
          { levelLabel: 'Log', text: 'ready' },
        ],
      },
    });
    const details = host.querySelector('details') as HTMLDetailsElement;
    expect(details).not.toBeNull();
    expect(details.open).toBe(false);
    expect(details.textContent).toContain('Error');
    expect(details.textContent).toContain('Log');
    expect(details.textContent).toContain('<img src=x onerror="alert(1)">');
    expect(details.querySelector('img')).toBeNull();
    expect(details.textContent).toContain('3 more lines not shown.');
  });
});

describe('runFeedEntryFromEvent for browser evidence', () => {
  const structured = (type: string, payload: unknown): AgentSSEEvent => ({
    type: 'structured_event',
    event: { id: 'ev-9', type, runId: 'run-1', payload, createdAt: 42 } as unknown as Extract<AgentSSEEvent, { type: 'structured_event' }>['event'],
  });

  it('makes an evidence entry from a screenshot event', () => {
    const entry = runFeedEntryFromEvent(
      structured('browser.screenshot.created', { artifact: { artifactId: 'artifact:1' }, url: 'http://localhost/', title: 'Home' }),
    );
    expect(entry).toMatchObject({ kind: 'evidence', title: 'Browser screenshot: Home', createdAt: 42, evidence: { kind: 'screenshot', runId: 'run-1', artifactId: 'artifact:1' } });
  });

  it('makes an evidence entry that warns when a console line is an error', () => {
    const entry = runFeedEntryFromEvent(structured('browser.console.message', { messages: [{ level: 'error', text: 'boom' }], omitted: 0 }));
    expect(entry).toMatchObject({ kind: 'evidence', title: 'Browser console: 1 line', status: 'warning' });
  });

  it('makes no entry from a screenshot event that names no artifact', () => {
    expect(runFeedEntryFromEvent(structured('browser.screenshot.created', { url: 'x' }))).toBeNull();
  });
});
