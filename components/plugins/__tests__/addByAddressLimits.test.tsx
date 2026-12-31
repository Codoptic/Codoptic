// @vitest-environment happy-dom
/** The name and address boxes stop a person at the length the server takes. The key box has no limit: a browser that cut a pasted key short would hide it, and the server's own message says what is wrong. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AddByAddress } from '../AddByAddress';
import { PLUGIN_NAME_MAX, PLUGIN_WHERE_MAX } from '@/lib/plugins/actionSchema';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

describe('Add by address boxes', () => {
  it('stops the name and address at the length the server accepts, and leaves the key unlimited', () => {
    act(() => root.render(<AddByAddress run={vi.fn(async () => null)} onClose={() => undefined} onAdded={() => undefined} />));
    const boxes = [...document.body.querySelectorAll('input')];
    expect(boxes.map((box) => box.maxLength)).toEqual([PLUGIN_NAME_MAX, PLUGIN_WHERE_MAX, -1]);
  });
});
