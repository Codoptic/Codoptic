import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MarkdownRenderer } from '../MarkdownRenderer';

vi.mock('mermaid', () => ({
  default: {
    initialize: vi.fn(),
    render: vi.fn(async () => ({ svg: '<svg data-testid="mermaid-diagram"></svg>' })),
  },
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function renderMarkdown(markdown: string, onOpenFile = vi.fn()) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);

  act(() => {
    root?.render(
      <MarkdownRenderer
        markdown={markdown}
        currentFilePath="docs/readme.md"
        rootPath="/repo"
        onOpenFile={onOpenFile}
      />,
    );
  });

  return { container, onOpenFile };
}

afterEach(() => {
  if (root) {
    act(() => root?.unmount());
  }
  container?.remove();
  root = null;
  container = null;
});

describe('MarkdownRenderer', () => {
  it('does not show the save marker that a workflow draft carries for the next reply', () => {
    const draft = 'Draft of /side-by-side-copy:\n\nReply yes to save it.\n<!-- workflow-save-pending {"runId":"wf-1","name":"side-by-side-copy","source":"workflow"} -->';
    const { container: shown } = renderMarkdown(draft);
    expect(shown.textContent).toContain('Reply yes to save it.');
    expect(shown.textContent).not.toContain('workflow-save-pending');
  });

  it('renders links, images, and mermaid diagrams', async () => {
    const markdown = [
      '# Guide',
      '',
      'See [notes](notes.txt).',
      '',
      '![Diagram caption](images/diagram.png)',
      '',
      '```mermaid',
      'graph TD;',
      '  A-->B;',
      '```',
    ].join('\n');
    const { container, onOpenFile } = renderMarkdown(markdown);

    const link = container.querySelector('a[href="notes.txt"]');
    expect(link).toBeTruthy();

    act(() => {
      link?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });

    expect(onOpenFile).toHaveBeenCalledWith('docs/notes.txt', { preview: false });

    const image = container.querySelector('img[alt="Diagram caption"]') as HTMLImageElement | null;
    expect(image?.src).toContain('/api/code-space/assets?');
    expect(container.textContent).toContain('Diagram caption');

    // A diagram is drawn once it stops changing (MERMAID_SETTLE_MS), so this waits for that and the first load of Mermaid.
    for (let i = 0; i < 100 && !container.querySelector('[data-testid="mermaid-diagram"]'); i += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    }

    expect(container.querySelector('[data-testid="mermaid-diagram"]')).toBeTruthy();
  });
});

describe('links', () => {
  it('keeps a link whose definition sits in its own block above the text', () => {
    const { container } = renderMarkdown('[1]: https://example.com/docs\n\nSee [1].');
    const link = Array.from(container.querySelectorAll('a')).find((item) => item.textContent === '1');
    expect(link?.getAttribute('href')).toBe('https://example.com/docs');
  });

  it('shows a javascript: link as plain text, not as an empty link that reloads the page', () => {
    const { container } = renderMarkdown('Click [x](javascript:alert(1)) now.');
    expect(container.querySelector('a[href=""]')).toBeNull();
    expect(container.querySelectorAll('a')).toHaveLength(0);
    expect(container.textContent).toContain('x');
  });
});

describe('Python dunder names', () => {
  it('keeps __init__ as typed, not bold', () => {
    const { container } = renderMarkdown('Call __init__ and __main__ here.');
    expect(container.querySelector('strong')).toBeNull();
    expect(container.textContent).toContain('__init__');
    expect(container.textContent).toContain('__main__');
  });
});

describe('footnotes', () => {
  it('keeps the Footnotes heading for screen readers only, not visible on the page', () => {
    const { container } = renderMarkdown('A claim[^1].\n\n[^1]: The source.');
    const heading = [...container.querySelectorAll('h2')].find((element) => element.textContent === 'Footnotes');
    expect(heading).toBeDefined();
    expect(heading?.classList.contains('sr-only')).toBe(true);
  });
});
