import { describe, expect, it } from 'vitest';
import { ASK_KEY, draftWithAsk, focusAtEnd, stageAsk, takeAsk } from '../draft';

function memory() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
}

describe('staged asks', () => {
  it('hands the words to the matching page once, then clears them', () => {
    const store = memory();
    stageAsk('tic', 'Find my slowest queries', store);
    expect(takeAsk('code', store)).toBeNull();
    expect(takeAsk('tic', store)).toBe('Find my slowest queries');
    expect(takeAsk('tic', store)).toBeNull();
  });

  it('ignores a value that is not a staged ask', () => {
    const store = memory();
    store.setItem(ASK_KEY, '{not json');
    expect(takeAsk('tic', store)).toBeNull();
    expect(store.getItem(ASK_KEY)).toBeNull();
  });
});

describe('the words put in a composer', () => {
  it('puts the asked words in an empty composer as they are', () => {
    expect(draftWithAsk('', 'Find my slowest queries')).toBe('Find my slowest queries');
    expect(draftWithAsk('   ', 'Find my slowest queries')).toBe('Find my slowest queries');
  });

  it('keeps an unsent draft and puts the asked words after it on a new line', () => {
    expect(draftWithAsk('Check the branch', 'Find my slowest queries')).toBe('Check the branch\nFind my slowest queries');
    expect(draftWithAsk('Check the branch\n', 'Find my slowest queries')).toBe('Check the branch\nFind my slowest queries');
  });

  it('leaves the draft alone when nothing was asked', () => {
    expect(draftWithAsk('Check the branch', null)).toBe('Check the branch');
  });
});

describe('the caret in a composer', () => {
  it('puts the caret after the last word of the editable box, and does not send anything', () => {
    const root = document.createElement('div');
    const box = document.createElement('div');
    box.setAttribute('contenteditable', 'true');
    box.textContent = 'Check the branch';
    root.append(box);
    document.body.append(root);
    expect(focusAtEnd(root)).toBe(true);
    const selection = window.getSelection();
    expect(selection?.focusNode).toBe(box);
    expect(selection?.focusOffset).toBe(box.childNodes.length);
    root.remove();
  });

  it('reports nothing to focus when there is no editable box', () => {
    expect(focusAtEnd(document.createElement('div'))).toBe(false);
  });
});
