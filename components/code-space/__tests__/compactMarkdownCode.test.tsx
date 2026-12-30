import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { COMPACT_MARKDOWN_COMPONENTS } from '../AgentPanel';
import { MarkdownRenderer } from '@/components/markdown/MarkdownRenderer';

vi.mock('mermaid', () => ({ default: { initialize: vi.fn(), render: vi.fn(async () => ({ svg: '' })) } }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

function renderChat(markdown: string): HTMLDivElement {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root?.render(<MarkdownRenderer markdown={markdown} componentsOverride={COMPACT_MARKDOWN_COMPONENTS} />);
  });
  return container;
}

describe('the chat draws a fenced block as one box, not a boxed line per line', () => {
  it('keeps the block code free of the inline box, and keeps the inline box for a word in a sentence', () => {
    const shown = renderChat('Draft:\n\n```markdown\n## tidy-a\n- mode: write\n```\n\nSee `tidy/a.md` here.');
    const block = shown.querySelector('pre code');
    expect(block?.className).toContain('language-markdown');
    expect(block?.className).not.toContain('border');
    const word = [...shown.querySelectorAll('code')].find((el) => el.textContent === 'tidy/a.md');
    expect(word?.className).toContain('border');
  });
});
