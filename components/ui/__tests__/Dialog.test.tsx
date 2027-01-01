import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Dialog } from '../Dialog';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;
HTMLDialogElement.prototype.showModal = function show() { this.open = true; };
HTMLDialogElement.prototype.close = function close() { this.open = false; };

let root: Root | null = null;
let container: HTMLDivElement | null = null;
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
});

function Host() {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button type="button" data-dialog-return>More</button>
      {open && <Dialog title="Skills" onClose={() => setOpen(false)} actions={<button type="button" onClick={() => setOpen(false)}>Done</button>}><p>Body</p></Dialog>}
    </>
  );
}

describe('V1-E6 point 3: closing a dialog never drops keyboard focus to the page', () => {
  it('when the dialog closes and focus is on the page, focus goes back to the marked opener', async () => {
    await act(async () => root!.render(<Host />));
    // Keyboard focus is on a control inside the dialog; when the dialog goes, that control goes with it.
    const done = [...container!.querySelectorAll('button')].find((b) => b.textContent === 'Done') as HTMLButtonElement;
    await act(async () => done.focus());
    await act(async () => done.click());
    expect(container!.querySelector('dialog')).toBeNull();
    // The page body also reads "More" here, so check the element itself, not its text.
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.tagName).toBe('BUTTON');
    expect(document.activeElement?.hasAttribute('data-dialog-return')).toBe(true);
  });
});
