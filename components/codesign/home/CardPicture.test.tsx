import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CardPicture } from './CardPicture';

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

const show = (boards: number) => act(() => root.render(<CardPicture src="/x.png" boards={boards} title="Pitch" />));

describe('CardPicture', () => {
  it('shows a stand-in and asks for no picture when a design has no boards', () => {
    show(0);
    expect(host.querySelector('img')).toBeNull();
    expect(host.querySelector('[role="img"][aria-label="Pitch: no picture yet"]')).not.toBeNull();
  });

  it('shows a placeholder while the picture is drawn, then the picture', () => {
    show(2);
    expect(host.querySelector('[data-picture="loading"]')).not.toBeNull();
    act(() => host.querySelector('img')!.dispatchEvent(new Event('load')));
    expect(host.querySelector('[data-picture="ready"]')).not.toBeNull();
  });

  it('replaces a picture that fails with the stand-in, never a broken icon', () => {
    show(2);
    act(() => host.querySelector('img')!.dispatchEvent(new Event('error')));
    expect(host.querySelector('img')).toBeNull();
    expect(host.querySelector('[role="img"][aria-label="Pitch: no picture yet"]')).not.toBeNull();
  });
});
