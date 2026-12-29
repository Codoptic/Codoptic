// @vitest-environment happy-dom
/**
 * The in-page recorder (extensions/browser/recorder.js), run on a page in happy-dom. It must report clicks, choices and field
 * changes by their words only: it never reads what was typed, and it says nothing about password, payment, hidden or code fields.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const DIR = path.join(process.cwd(), 'extensions/browser');
const stopRecorder = () => (globalThis as { __codopticRecorderStop?: () => void }).__codopticRecorderStop?.();
const read = (file: string) => readFileSync(path.join(DIR, file), 'utf8');

let sent: unknown[];

function boot(): void {
  sent = [];
  (globalThis as Record<string, unknown>).chrome = {
    runtime: { sendMessage: vi.fn((message: { codopticRecord: unknown }) => { sent.push(message.codopticRecord); return Promise.resolve(); }) },
  };
  // The extension's own script world: the rules first, then the recorder, the same order the background uses.
  const holder = { exports: {} as Record<string, unknown> };
  new Function("module", read("redact.js"))(holder);
  (globalThis as Record<string, unknown>).CodopticRedact = holder.exports;
  new Function(read('recorder.js'))();
}

beforeEach(() => {
  document.body.innerHTML = '';
  delete (globalThis as Record<string, unknown>).__codopticRecorder;
});
afterEach(() => {
  stopRecorder();
});

/** A page as the recorder meets it: the page's own words first, then the recorder is injected into it. */
const html = (markup: string) => {
  stopRecorder();
  document.body.innerHTML = markup;
  delete (globalThis as Record<string, unknown>).__codopticRecorder;
  boot();
};
const click = (selector: string) => document.querySelector(selector)!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
const change = (selector: string) => document.querySelector(selector)!.dispatchEvent(new Event('change', { bubbles: true }));

describe('what the recorder reports', () => {
  it('a click on a button is its visible name and role', () => {
    html('<button id="go">Save</button>');
    click('#go');
    expect(sent).toEqual([{ kind: 'click', role: 'button', name: 'Save' }]);
  });

  it('a filled field is reported by its label, and the typed value is never read or sent', () => {
    html('<label for="c">Client name</label><input id="c" type="text" value="Jane Smith">');
    const input = document.querySelector('#c') as HTMLInputElement;
    const valueRead = vi.spyOn(input, 'value', 'get');
    change('#c');
    expect(sent).toEqual([{ kind: 'fill', label: 'Client name' }]);
    expect(valueRead).not.toHaveBeenCalled();
    expect(JSON.stringify(sent)).not.toContain('Jane');
  });

  it('a choice from a dropdown is the option picked, not anything typed', () => {
    html('<label for="p">Plan</label><select id="p"><option>Basic</option><option selected>Pro</option></select>');
    change('#p');
    expect(sent).toEqual([{ kind: 'choose', role: 'combobox', name: 'Plan', choice: 'Pro' }]);
  });

  it('a tick box is reported as on or off', () => {
    html('<label for="n">Newsletter</label><input id="n" type="checkbox" checked>');
    change('#n');
    expect(sent).toEqual([{ kind: 'choose', role: 'checkbox', name: 'Newsletter', choice: 'on' }]);
  });
});

describe('what the recorder never reports', () => {
  it.each([
    ['a hidden field', '<input id="x" type="hidden" name="csrf">'],
    ['a field inside a hidden part of the page', '<div hidden><label for="x">Notes</label><input id="x" type="text"></div>'],
  ])('%s gives no step at all', (_name, markup) => {
    html(markup);
    change('#x');
    expect(sent).toEqual([]);
  });

  it.each([
    ['a password field', '<label for="x">Your details</label><input id="x" type="password">'],
    ['a card number', '<label for="x">Number</label><input id="x" type="text" autocomplete="cc-number">'],
    ['a one-time code', '<label for="x">Enter the code</label><input id="x" type="text" autocomplete="one-time-code">'],
    ['a field named like a card', '<label for="x">Number</label><input id="x" type="text" name="card_number">'],
    ['a file picker', '<label for="x">Upload</label><input id="x" type="file">'],
  ])('%s is a placeholder with no words in it', (_name, markup) => {
    html(markup);
    change('#x');
    expect(sent).toEqual([{ kind: 'skipped' }]);
  });

  it('a click on a password field is a placeholder, and on a control hidden from the page gives nothing', () => {
    html('<input id="x" type="password"><div aria-hidden="true"><button id="b">Secret</button></div>');
    click('#x');
    click('#b');
    expect(sent).toEqual([{ kind: 'skipped' }]);
  });

  it('a field whose words only look private is kept', () => {
    html('<label for="x">Passenger name</label><input id="x" type="text">');
    change('#x');
    expect(sent).toEqual([{ kind: 'fill', label: 'Passenger name' }]);
  });
});

describe('what the recorder reads from an editable element: its label, never its words', () => {
  const TYPED = 'My secret plan';

  it('a contenteditable combobox is recorded by its label, and the typed words are not read', () => {
    html(`<span id="l">Search fruit</span><div id="c" role="combobox" contenteditable="true" aria-labelledby="l">${TYPED}</div>`);
    click('#c');
    expect(sent).toEqual([{ kind: 'click', role: 'combobox', name: 'Search fruit' }]);
    expect(JSON.stringify(sent)).not.toMatch(/secret|plan/);
  });

  it('a contenteditable with no label gives an empty name, never its text', () => {
    html(`<div id="c" role="combobox" contenteditable="true">${TYPED}</div>`);
    click('#c');
    expect(sent).toEqual([{ kind: 'click', role: 'combobox', name: '' }]);
    expect(JSON.stringify(sent)).not.toMatch(/secret|plan/);
  });

  it('a textarea inside a labelled listbox wrapper is recorded by the label only', () => {
    html(`<label for="t">Fruit notes</label><div role="listbox"><textarea id="t">${TYPED}</textarea></div>`);
    click('div[role="listbox"]');
    expect(sent).toEqual([{ kind: 'click', role: 'listbox', name: 'Fruit notes' }]);
    expect(JSON.stringify(sent)).not.toMatch(/secret|plan/);
  });

  it('an input inside a labelled combobox wrapper, with a value, is recorded by the label only', () => {
    html('<div id="w" role="combobox" aria-label="Fruit"><input id="i" type="text" value="My secret plan"></div>');
    click('#w');
    expect(sent).toEqual([{ kind: 'click', role: 'combobox', name: 'Fruit' }]);
    expect(JSON.stringify(sent)).not.toMatch(/secret|plan/);
  });

  it('a button inside an editable region takes the field label, not its own words', () => {
    html(`<span id="l">Notes</span><div role="combobox" contenteditable="true" aria-labelledby="l">${TYPED}<button id="b">${TYPED}</button></div>`);
    click('#b');
    expect(JSON.stringify(sent)).not.toMatch(/secret|plan/);
    expect(sent).toEqual([{ kind: 'click', role: 'button', name: 'Notes' }]);
  });

  it('a role=textbox or searchbox is filled in, not clicked, and its words are never read', () => {
    html(`<div id="s" role="searchbox" contenteditable="true">${TYPED}</div>`);
    click('#s');
    expect(sent).toEqual([]);
    expect(JSON.stringify(sent)).not.toMatch(/secret|plan/);
  });

  it('a contenteditable that was typed in is filled by its label when the person leaves it', () => {
    html(`<span id="l">Client notes</span><div id="c" role="textbox" contenteditable="true" aria-labelledby="l"></div>`);
    const box = document.querySelector('#c') as HTMLElement;
    box.dispatchEvent(new Event('input', { bubbles: true }));
    box.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    expect(sent).toEqual([{ kind: 'fill', label: 'Client notes' }]);
  });
});

describe('the mark and the stop', () => {
  it('shows a recording mark on the page, and removes it and its listeners when stopped', () => {
    html('<button id="go">Go</button>');
    expect(document.getElementById('codoptic-recording-mark')?.textContent).toBe('Codoptic is recording this tab');
    stopRecorder();
    expect(document.getElementById('codoptic-recording-mark')).toBeNull();
    click('#go');
    expect(sent).toEqual([]);
  });

  it('does not add a second mark or a second set of listeners when run again', () => {
    html('<button id="go">Go</button>');
    new Function(read('recorder.js'))();
    click('#go');
    expect(document.querySelectorAll('#codoptic-recording-mark')).toHaveLength(1);
    expect(sent).toEqual([{ kind: 'click', role: 'button', name: 'Go' }]);
  });
});
