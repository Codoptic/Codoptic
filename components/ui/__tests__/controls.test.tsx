import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Trash2 } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Button, IconButton, Menu, Segmented, type MenuItem } from '..';
import { placeBeside } from '../floating';

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});
const render = (node: React.ReactNode) => act(() => root.render(node));
const press = (key: string) => act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));

describe('IconButton', () => {
  it('has a name, and shows its tooltip after a short hover', () => {
    render(<IconButton icon={Trash2} label="Delete schedule" tone="stop" />);
    const button = host.querySelector('button')!;
    expect(button.getAttribute('aria-label')).toBe('Delete schedule');
    act(() => void button.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })));
    expect(document.querySelector('[role=tooltip]')).toBeNull();
    act(() => vi.advanceTimersByTime(400));
    expect(document.querySelector('[role=tooltip]')?.textContent).toBe('Delete schedule');
    act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(document.querySelector('[role=tooltip]')).toBeNull();
  });

  it('cannot be pressed twice while busy, and keeps its keyboard focus', () => {
    const press = vi.fn();
    render(<Button busy onClick={press}>Save</Button>);
    const button = host.querySelector('button')!;
    expect(button.disabled).toBe(false);
    expect(button.getAttribute('aria-disabled')).toBe('true');
    button.focus();
    act(() => button.click());
    expect(press).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(button);
  });
});

describe('Menu', () => {
  const open = (items: MenuItem[]) => {
    render(<Menu label="Actions" trigger={(props) => <button {...props}>Actions</button>} items={items} />);
    act(() => document.querySelector('button')!.click());
  };
  const listed = () => [...document.querySelectorAll('[role^="menuitem"]')].map((item) => item.textContent);

  it('runs an item by its key, shows the key, and leaves a disabled one alone', () => {
    const pin = vi.fn();
    const remove = vi.fn();
    const items: MenuItem[] = [{ id: 'pin', label: 'Pin', shortcut: 'P', onSelect: pin }, { id: 'delete', label: 'Delete', shortcut: 'Backspace', disabled: true, onSelect: remove }];
    open(items);
    expect(listed()).toEqual(['PinP', 'Delete⌫']);
    press('Backspace');
    expect(remove).not.toHaveBeenCalled();
    press('p');
    expect(pin).toHaveBeenCalledOnce();
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });

  it('opens a second list with a way back, by click and by keyboard', () => {
    const go = vi.fn();
    open([{ id: 'move', label: 'Move', items: [{ id: 'a', label: 'alpha', onSelect: go }] }, { id: 'x', label: 'Other', onSelect: vi.fn() }]);
    press('ArrowRight');
    expect(listed()).toEqual(['Move', 'alpha']);
    expect(document.activeElement?.textContent).toBe('alpha');
    press('ArrowLeft');
    expect(listed()).toEqual(['Move', 'Other']);
    act(() => document.querySelector<HTMLButtonElement>('[role="menuitem"]')!.click());
    act(() => document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')[1]!.click());
    expect(go).toHaveBeenCalledOnce();
  });

  it('narrows a searchable list as you type, and offers to make what is missing', async () => {
    const pick = vi.fn();
    render(
      <Menu label="Branch" search="Find a branch" trigger={(props) => <button {...props}>Branch</button>} items={['main', 'fix/total'].map((label) => ({ id: label, label, checked: label === 'main', onSelect: () => pick(label) }))} offer={(typed) => ({ id: 'new', label: `New ${typed}`, onSelect: () => pick(`new:${typed}`) })} />,
    );
    act(() => document.querySelector('button')!.click());
    const box = document.querySelector<HTMLInputElement>('[role="menu"] input')!;
    const type = (text: string) =>
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box, text);
        box.dispatchEvent(new Event('input', { bubbles: true }));
      });
    type('TOT');
    expect([...document.querySelectorAll('[role^="menuitem"]')].map((item) => item.textContent)).toEqual(['fix/total', 'New TOT']);
    type('zebra');
    act(() => void box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    expect(pick).toHaveBeenCalledWith('new:zebra');
  });

  it('opens on the chosen item, moves with arrows and letters, and gives focus back', () => {
    const pick = vi.fn();
    render(
      <Menu label="Mode" trigger={(props) => <button {...props}>Mode</button>} items={['Ask', 'Plan', 'Code'].map((label) => ({ id: label, label, checked: label === 'Plan', onSelect: () => pick(label) }))} />,
    );
    const trigger = host.querySelector('button')!;
    act(() => trigger.click());
    const label = () => (document.activeElement as HTMLElement).dataset.label;
    expect(label()).toBe('plan');
    press('ArrowDown');
    expect(label()).toBe('code');
    press('ArrowDown');
    expect(label()).toBe('ask');
    press('c');
    expect(label()).toBe('code');
    act(() => (document.activeElement as HTMLElement).click());
    expect(pick).toHaveBeenCalledWith('Code');
    expect(document.querySelector('[role=menu]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});

describe('Segmented', () => {
  it('moves with the arrow keys and wraps', () => {
    const change = vi.fn();
    render(<Segmented label="View" value="b" options={[{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }]} onChange={change} />);
    act(() => host.querySelector<HTMLButtonElement>('[aria-checked=true]')!.focus());
    press('ArrowRight');
    expect(change).toHaveBeenCalledWith('a');
  });
});

describe('placeBeside', () => {
  const view = { width: 400, height: 300 };
  it('flips when there is no room and stays inside the window', () => {
    expect(placeBeside({ left: 380, top: 4, bottom: 36, width: 20 }, { width: 100, height: 30 }, view, 'top')).toEqual({ left: 292, top: 42 });
    expect(placeBeside({ left: 0, top: 100, bottom: 140, width: 70 }, { width: 100, height: 30 }, view, 'right')).toEqual({ left: 76, top: 105 });
    expect(placeBeside({ left: 0, top: 260, bottom: 292, width: 20 }, { width: 200, height: 100 }, view, 'bottom', 'start')).toEqual({ left: 8, top: 154 });
  });
});
