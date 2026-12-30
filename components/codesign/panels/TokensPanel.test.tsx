import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Design, DesignOp } from '@/lib/codesign/types';
import { buildSample } from '@/lib/codesign/samples/build';
import { SAMPLES } from '@/lib/codesign/samples';
import { applyOps } from '@/lib/codesign/ops';
import { TokensPanel } from './TokensPanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

/** Renders the panel; each change is applied to the design as the app does, and the panel shows the result. */
function render(start: Design) {
  let current = start;
  const apply = vi.fn((ops: DesignOp[], _label: string, _merge?: string) => {
    const outcome = applyOps(current, ops);
    if (outcome.ok) {
      current = outcome.design;
      draw();
    }
  });
  const draw = () => act(() => root.render(<TokensPanel design={current} apply={apply} />));
  draw();
  return { apply, now: () => current };
}

const landing = () => buildSample(SAMPLES[1]!).design;

function typeAndEnter(input: HTMLInputElement, text: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  act(() => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
}

describe('TokensPanel', () => {
  it('lists the tokens in groups by kind', () => {
    render(landing());
    const headings = [...host.querySelectorAll('h2')].map((h) => h.textContent);
    expect(headings).toEqual(expect.arrayContaining(['Colours']));
    expect(host.querySelector('section[aria-label="Colours"]')).not.toBeNull();
  });

  it('changes a value, and that is one change for the whole design', () => {
    const { apply } = render(landing());
    const input = host.querySelector<HTMLInputElement>('input[aria-label="Value of colour-accent"]')!;
    typeAndEnter(input, '#ff0000');
    const [ops, label] = apply.mock.calls[0] as unknown as [DesignOp[], string];
    expect(label).toBe('Changed colour-accent');
    expect(ops).toEqual([{ op: 'token.put', token: expect.objectContaining({ name: 'colour-accent', value: '#ff0000' }) }]);
  });

  it('shows how many places use a token', () => {
    render(landing());
    expect(host.textContent).toMatch(/Used in \d+ places?/);
  });

  it('asks what replaces a token in use, and does not remove it until it is answered', () => {
    const { apply, now } = render(landing());
    const remove = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Remove' && b.closest('li')?.textContent?.includes('colour-accent'))!;
    act(() => remove.click());
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Replace colour-accent with"]');
    expect(select).not.toBeNull();
    expect(apply).not.toHaveBeenCalled();
    expect(now().tokens.some((t) => t.name === 'colour-accent')).toBe(true);
  });

  it('renames a token and every use follows, with the old name gone', () => {
    const { apply, now } = render(landing());
    const rename = host.querySelector<HTMLButtonElement>('button[aria-label="Rename colour-accent"]')!;
    act(() => rename.click());
    const input = host.querySelector<HTMLInputElement>('input[aria-label="New name for colour-accent"]')!;
    typeAndEnter(input, 'colour-action');
    expect(apply).toHaveBeenCalledTimes(1);
    expect(now().tokens.some((t) => t.name === 'colour-action')).toBe(true);
    expect(now().tokens.some((t) => t.name === 'colour-accent')).toBe(false);
  });

  it('says a rename that is taken is not allowed, and changes nothing', () => {
    const { apply } = render(landing());
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Rename colour-accent"]')!.click());
    typeAndEnter(host.querySelector<HTMLInputElement>('input[aria-label="New name for colour-accent"]')!, 'colour-paper');
    expect(apply).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/already exists/);
  });

  it('adds a token of the chosen kind', () => {
    const { apply, now } = render(landing());
    const kind = host.querySelector<HTMLSelectElement>('#token-kind')!;
    act(() => {
      kind.value = 'space';
      kind.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const add = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Add')!;
    act(() => add.click());
    expect(apply).toHaveBeenCalledTimes(1);
    expect(now().tokens.some((t) => t.kind === 'space')).toBe(true);
  });

  it('shows one swatch that opens the picker, with the name and the value on the same row', () => {
    render(landing());
    const li = host.querySelector<HTMLInputElement>('input[aria-label="Value of colour-accent"]')!.closest('li')!;
    const picker = li.querySelector<HTMLInputElement>('input[type="color"]')!;
    const value = li.querySelector<HTMLInputElement>('input[aria-label="Value of colour-accent"]')!;
    expect(picker).not.toBeNull();
    // The picker and the value box share the row; the value box sits in its own fixed-width wrapper.
    expect(picker.parentElement).toBe(value.parentElement!.parentElement);
    expect(li.querySelectorAll('span[aria-hidden]').length).toBe(0);
  });

  it('says what happens to the places when a token in use is removed, and defaults to keeping their look', () => {
    render(landing());
    const li = host.querySelector<HTMLInputElement>('input[aria-label="Value of colour-accent"]')!.closest('li')!;
    const remove = [...li.querySelectorAll('button')].find((b) => b.textContent === 'Remove')!;
    act(() => remove.click());
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Replace colour-accent with"]')!;
    expect(select.value).toBe('value:');
    expect(li.textContent).toContain('Undo brings it back');
  });

  it('keeps each value box at a fixed width inside its row, so the name and Remove stay in view', () => {
    render(landing());
    const value = host.querySelector<HTMLInputElement>('input[aria-label="Value of colour-accent"]')!;
    expect(value.parentElement!.className).toContain('w-28');
    expect(value.parentElement!.className).toContain('shrink-0');
  });
});
