import React, { act, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSuggest } from '../Suggest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let box: HTMLDivElement;

function Box() {
  const [text, setText] = useState('');
  const ref = useRef<HTMLTextAreaElement | null>(null);
  const suggest = useSuggest({ projectId: 'p1', text, setText, box: ref });
  return <>{suggest.list}<textarea ref={ref} value={text} onChange={() => undefined} /><button type="button" id="at" onClick={() => suggest.open('@')}>@</button></>;
}

const settle = (ms = 0) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(String(url).includes('/commands')
    ? { commands: [], resources: [{ server: 'notes', uri: 'note://plan', name: 'Launch plan' }] }
    : { files: [{ path: 'lib/plan.ts' }] })));
  box = document.createElement('div');
  document.body.appendChild(box);
  root = createRoot(box);
});
afterEach(() => { act(() => root.unmount()); box.remove(); vi.unstubAllGlobals(); });

describe('@ on the phone', () => {
  it('offers tool server resources after the files, and puts the word the run reads in the message', async () => {
    act(() => root.render(<Box />));
    await settle();
    act(() => box.querySelector<HTMLButtonElement>('#at')!.click());
    await settle(160);
    const rows = [...box.querySelectorAll<HTMLButtonElement>('ul button')];
    expect(rows.map((row) => row.textContent)).toEqual(['plan.tslib', 'Launch planFrom notes']);
    act(() => rows[1]!.click());
    await settle();
    expect(box.querySelector('textarea')!.value).toBe('@notes:note://plan ');
  });
});
