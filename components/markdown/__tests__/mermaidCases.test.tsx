import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MermaidDiagram } from '../Mermaid';

const render = vi.fn();
vi.mock('mermaid', () => ({ default: { initialize: vi.fn(), render: (...args: unknown[]) => render(...args) } }));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

/** Waits until the check passes: Mermaid is loaded the first time a diagram is drawn, which takes a moment. */
async function until(check: () => boolean) {
  for (let i = 0; i < 100 && !check(); i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  }
}

async function mount(source: string, theme: 'light' | 'dark' = 'light') {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<MermaidDiagram source={source} theme={theme} />);
  });
  await until(() => Boolean(container?.querySelector('[data-mermaid], pre')));
  return container;
}

beforeEach(() => render.mockReset());
afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

describe('Mermaid, case by case', () => {
  it('draws a valid flowchart and offers its source one click away', async () => {
    render.mockResolvedValue({ svg: '<svg data-testid="drawn"></svg>' });
    const box = await mount('flowchart TD\n  A --> B');
    expect(box.querySelector('[data-testid="drawn"]')).not.toBeNull();
    const toggle = box.querySelector('button[aria-label="Show diagram source"]') as HTMLButtonElement;
    expect(toggle).not.toBeNull();
    expect(box.querySelector('pre')).toBeNull();
    await act(async () => toggle.click());
    expect(box.querySelector('pre')?.textContent).toBe('flowchart TD\n  A --> B');
    expect(box.querySelector('button[aria-label="Hide diagram source"]')).not.toBeNull();
  });

  it('shows a plain code block when the source is invalid, with no error text on the page', async () => {
    render.mockResolvedValue(undefined);
    const box = await mount('flowchart TD\n  A -->');
    expect(box.querySelector('pre')?.textContent).toBe('flowchart TD\n  A -->');
    expect(box.textContent).toContain('could not be drawn');
    expect(box.textContent).not.toContain('Mermaid render failed');
    expect(box.querySelector('[data-mermaid]')).toBeNull();
  });

  it('never asks Mermaid to draw a diagram that would load an outside file', async () => {
    const box = await mount('flowchart TD\n  A["<img src=https://example.com/x.png>"] --> B');
    expect(render).not.toHaveBeenCalled();
    expect(box.querySelector('pre')?.textContent).toContain('example.com');
  });

  it('draws with securityLevel strict, the default for every diagram', async () => {
    render.mockResolvedValue({ svg: '<svg></svg>' });
    const mermaid = (await import('mermaid')).default as unknown as { initialize: ReturnType<typeof vi.fn> };
    // Mermaid is set up once per theme, so the dark page asks for a new set-up.
    await mount('sequenceDiagram\n  A->>B: hi', 'dark');
    expect(mermaid.initialize).toHaveBeenCalledWith(expect.objectContaining({ securityLevel: 'strict' }));
  });
});
