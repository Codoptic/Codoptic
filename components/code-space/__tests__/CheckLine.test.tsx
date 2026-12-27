import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { CheckLine } from '../CheckLine';
import { failedPart } from '../checkOutput';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
let container: HTMLDivElement | null = null;

function render(node: React.ReactElement) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root?.render(node));
  return container;
}

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

const BUILD = '> fretboard@2.0.0 build\n> next build ▲ Next.js 16.5.1 (Turbopack)\n✓ Compiled successfully in 1150ms\nFinished TypeScript in 429ms';

describe('a check in the conversation', () => {
  it('shows a passed check as one line with its command, and opens to the output only when asked', () => {
    const el = render(<CheckLine status="passed" command="npm run build" output={BUILD} at={Date.UTC(2026, 11, 27, 4, 0)} />);
    expect(el.textContent).toContain('Passed');
    expect(el.textContent).toContain('npm run build');
    expect(el.textContent).not.toContain('Compiled successfully');
    act(() => el.querySelector('button')?.click());
    expect(el.textContent).toContain('Compiled successfully');
  });

  it('shows only the part that failed for a failed check', () => {
    const output = ['line one', 'line two', 'line three', 'line four', 'error TS2322: Type string is not assignable', 'Found 1 error.'].join('\n');
    const el = render(<CheckLine status="failed" command="npm run typecheck" output={output} at={0} />);
    act(() => el.querySelector('button')?.click());
    const shown = el.querySelector('pre')?.textContent ?? '';
    expect(shown).toContain('error TS2322');
    expect(shown).toContain('Found 1 error.');
    expect(shown).not.toContain('line one');
  });

  it('has no output to open when there is none', () => {
    const el = render(<CheckLine status="skipped" command="npm test" at={0} />);
    expect(el.querySelector('button')?.disabled).toBe(true);
  });

  it('keeps the last lines of a failure that names no error', () => {
    const lines = Array.from({ length: 30 }, (_, i) => `step ${i}`);
    const part = failedPart(lines.join('\n'));
    expect(part.split('\n')[0]).toBe('step 10');
    expect(part).toContain('step 29');
  });
});
