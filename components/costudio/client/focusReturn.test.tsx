import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useFocusReturn } from './focusReturn';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let box: HTMLDivElement;
beforeEach(() => {
  box = document.body.appendChild(document.createElement('div'));
});
afterEach(() => box.remove());

function Screen() {
  const [open, setOpen] = useState(false);
  const remember = useFocusReturn(open);
  return (
    <>
      <button type="button" onClick={() => { remember(); setOpen(true); }}>Open export</button>
      {open ? <div role="dialog"><button type="button" onClick={() => setOpen(false)}>Close</button></div> : null}
    </>
  );
}

describe('focus after a dialog closes', () => {
  it('goes back to the button that opened the dialog', async () => {
    const root = createRoot(box);
    await act(async () => root.render(<Screen />));
    const opener = box.querySelector('button')!;
    opener.focus();
    await act(async () => opener.click());
    await act(async () => box.querySelector<HTMLButtonElement>('[role="dialog"] button')!.click());
    expect(document.activeElement).toBe(opener);
    root.unmount();
  });

  it('does nothing on the first render, before any dialog has opened', async () => {
    const root = createRoot(box);
    await act(async () => root.render(<Screen />));
    expect(document.activeElement).not.toBe(box.querySelector('button'));
    root.unmount();
  });
});
