import React, { act, useImperativeHandle, forwardRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PictureTray } from '../pictures/PictureTray';
import { bytesToBase64, fitWithin, isPictureFile, usePictureDraft, type DraftPicture } from '../pictures/pictureDraft';
import { FileMentionInput } from '../FileMentionInput';
import { buildMentionIndex } from '@/lib/code-space/mentions/index';

let container: HTMLDivElement | null = null;
let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  container = null;
  root = null;
});

function mount(node: React.ReactElement) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root?.render(node));
  return container;
}

const picture = (id: string, name: string): DraftPicture => ({ id, name, mediaType: 'image/png', data: 'AAAA', previewUrl: 'blob:x' });

describe('PictureTray', () => {
  it('shows the count, names each thumbnail for removal, and says where pictures go', () => {
    const onRemove = vi.fn();
    const host = mount(<PictureTray items={[picture('p1', 'home.png'), picture('p2', 'cart.jpg')]} error={null} busy={false} onAdd={vi.fn()} onRemove={onRemove} />);
    expect(host.textContent).toContain('2 of 5 pictures');
    expect(host.textContent).toContain('Pictures are sent to the model provider');
    const remove = host.querySelector('button[aria-label="Remove picture: cart.jpg"]') as HTMLButtonElement;
    expect(remove).not.toBeNull();
    act(() => remove.click());
    expect(onRemove).toHaveBeenCalledWith('p2');
  });

  it('stops adding at five pictures', () => {
    const items = ['a', 'b', 'c', 'd', 'e'].map((id) => picture(id, `${id}.png`));
    const host = mount(<PictureTray items={items} error={null} busy={false} onAdd={vi.fn()} onRemove={vi.fn()} />);
    const add = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Add picture') as HTMLButtonElement;
    expect(add.disabled).toBe(true);
  });

  it('announces an error as an alert', () => {
    const host = mount(<PictureTray items={[]} error="Only PNG, JPEG, WebP and GIF pictures can be attached." busy={false} onAdd={vi.fn()} onRemove={vi.fn()} />);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('Only PNG, JPEG, WebP and GIF pictures can be attached.');
  });

  it('passes chosen files to onAdd', () => {
    const onAdd = vi.fn();
    const host = mount(<PictureTray items={[]} error={null} busy={false} onAdd={onAdd} onRemove={vi.fn()} />);
    const input = host.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input.accept).toContain('image/webp');
    expect(input.accept).not.toContain('svg');
    const file = new File(['x'], 'a.png', { type: 'image/png' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    act(() => input.dispatchEvent(new Event('change', { bubbles: true })));
    expect(onAdd).toHaveBeenCalledWith([file]);
  });
});

describe('picture helpers', () => {
  it('accepts only the four picture types, never SVG', () => {
    expect(isPictureFile({ type: 'image/png' })).toBe(true);
    expect(isPictureFile({ type: 'image/gif' })).toBe(true);
    expect(isPictureFile({ type: 'image/svg+xml' })).toBe(false);
    expect(isPictureFile({ type: '' })).toBe(false);
  });

  it('shrinks the longest side and never enlarges', () => {
    expect(fitWithin(3000, 1500, 1568)).toEqual({ width: 1568, height: 784 });
    expect(fitWithin(800, 600, 1568)).toEqual({ width: 800, height: 600 });
  });

  it('encodes bytes as base64 without a data-URL prefix', () => {
    expect(bytesToBase64(new TextEncoder().encode('hi'))).toBe('aGk=');
    expect(bytesToBase64(new Uint8Array(40000).fill(7)).length).toBe(Math.ceil(40000 / 3) * 4);
  });
});

describe('usePictureDraft', () => {
  it('refuses a file that is not a picture, without adding anything', async () => {
    const Harness = forwardRef<{ add: (files: File[]) => Promise<void>; items: () => number; error: () => string | null }, object>(function Harness(_props, ref) {
      const draft = usePictureDraft();
      useImperativeHandle(ref, () => ({ add: draft.add, items: () => draft.items.length, error: () => draft.error }));
      return <span>{draft.error ?? 'none'}</span>;
    });
    const handle = { current: null as null | { add: (files: File[]) => Promise<void>; items: () => number; error: () => string | null } };
    mount(<Harness ref={(value: unknown) => { handle.current = value as typeof handle.current; }} />);
    await act(async () => {
      await handle.current!.add([new File(['<svg/>'], 'icon.svg', { type: 'image/svg+xml' })]);
    });
    expect(handle.current!.items()).toBe(0);
    expect(handle.current!.error()).toBe('Only PNG, JPEG, WebP and GIF pictures can be attached.');
  });
});

describe('pasting pictures into the prompt box', () => {
  function pasteInto(editor: HTMLElement, files: File[], text = '') {
    const event = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: { files, getData: (type: string) => (type === 'text/plain' ? text : '') } });
    act(() => editor.dispatchEvent(event));
    return event;
  }

  it('hands pasted picture files to onPictureFiles and leaves plain text to the editor', () => {
    const onPictureFiles = vi.fn();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() =>
      root!.render(
        <FileMentionInput value="" onChange={vi.fn()} onSubmit={vi.fn()} mentionIndex={buildMentionIndex(['a.ts'])} onPictureFiles={onPictureFiles} />,
      ),
    );
    const editor = container.querySelector('[data-testid="mention-editor"]') as HTMLElement;
    const shot = new File(['png'], 'shot.png', { type: 'image/png' });
    const event = pasteInto(editor, [shot]);
    expect(onPictureFiles).toHaveBeenCalledWith([shot]);
    expect(event.defaultPrevented).toBe(true);

    onPictureFiles.mockClear();
    pasteInto(editor, [], 'plain words');
    expect(onPictureFiles).not.toHaveBeenCalled();
  });
});
