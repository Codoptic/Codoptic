import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { ToolGroup } from '../AgentPanel';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

// A tool server's picture shows on the tool line at once, and its link is a safe link that opens in a new tab.
describe('ToolGroup media', () => {
  it('shows the picture small and the link as an https link, without expanding the line', () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    const item = {
      id: 'tools:c1',
      kind: 'tool_group' as const,
      text: 'Ran mcp charts render',
      running: false,
      failed: 0,
      createdAt: 1,
      calls: [
        {
          id: 'c1',
          name: 'mcp__charts__render',
          label: 'Render chart',
          status: 'success' as const,
          pictures: ['6f0d/1-picture-1.png'],
          links: [{ uri: 'https://example.test/chart', name: 'Source' }],
        },
      ],
    };
    act(() => root?.render(<ToolGroup item={item} />));
    const img = container.querySelector<HTMLImageElement>('img');
    expect(img?.getAttribute('src')).toBe('/api/code-space/attachment?id=6f0d%2F1-picture-1.png');
    expect(container.querySelector<HTMLButtonElement>('button[aria-label="Open the picture from Render chart larger"]')).toBeTruthy();
    const link = container.querySelector<HTMLAnchorElement>('a[href="https://example.test/chart"]');
    expect(link?.textContent).toContain('Source');
    expect(link?.getAttribute('rel')).toContain('noopener');
  });
});
