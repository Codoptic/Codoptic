// @vitest-environment happy-dom
/** The Add by address boxes stop a person at the same length the server takes, so a long name or address is caught in the box. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AddByAddress } from '../AddByAddress';
import { PLUGIN_KEY_MAX, PLUGIN_NAME_MAX, PLUGIN_WHERE_MAX } from '@/lib/plugins/actionSchema';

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
  it('stops each box at the length the server accepts', () => {
    act(() => root.render(<AddByAddress run={vi.fn(async () => null)} onClose={() => undefined} onAdded={() => undefined} />));
    const boxes = [...document.body.querySelectorAll('input')];
    expect(boxes.map((box) => box.maxLength)).toEqual([PLUGIN_NAME_MAX, PLUGIN_WHERE_MAX, PLUGIN_KEY_MAX]);
  });
});
