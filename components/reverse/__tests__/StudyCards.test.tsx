import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StudyCards } from '../StudyCards';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CALLS = [{
  name: 'reverse_spec',
  status: 'success',
  input: { title: 'Demo spec' },
  output: 'Study: t_0123456789ab/study-one-ok',
}];

describe('StudyCards', () => {
  let root: Root;
  let host: HTMLDivElement;

  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ markdown: '# Spec', diagram: 'node Session' }), { status: 200, headers: { 'content-type': 'application/json' } })));
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  it('puts Open the diagram on an icon and keeps Read the spec as an icon', async () => {
    await act(async () => {
      root.render(<StudyCards toolCalls={CALLS} projectRoot="/tmp/study" />);
    });
    const read = Array.from(host.querySelectorAll('button')).find((button) => button.getAttribute('aria-label') === 'Read the spec');
    expect(read).toBeTruthy();
    await act(async () => { read!.click(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    const open = Array.from(host.querySelectorAll('button')).find((button) => button.getAttribute('aria-label') === 'Open the diagram' || button.textContent?.trim() === 'Open the diagram');
    expect(open).toBeTruthy();
    expect(open?.getAttribute('aria-label')).toBe('Open the diagram');
    expect(open?.textContent?.trim()).toBe('');
  });
});
