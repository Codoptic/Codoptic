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
    ['a password field', '<label for="x">Your details</label><input id="x" type="password">'],
    ['a hidden field', '<input id="x" type="hidden" name="csrf">'],
    ['a field inside a hidden part of the page', '<div hidden><label for="x">Notes</label><input id="x" type="text"></div>'],
    ['a card number', '<label for="x">Number</label><input id="x" type="text" autocomplete="cc-number">'],
    ['a one-time code', '<label for="x">Enter the code</label><input id="x" type="text" autocomplete="one-time-code">'],
    ['a field named like a card', '<label for="x">Number</label><input id="x" type="text" name="card_number">'],
    ['a file picker', '<label for="x">Upload</label><input id="x" type="file">'],
  ])('%s gives no step at all', (_name, markup) => {
    html(markup);
    change('#x');
    expect(sent).toEqual([]);
  });

  it('a click on a password field, or on a control hidden from the page, gives nothing', () => {
    html('<input id="x" type="password"><div aria-hidden="true"><button id="b">Secret</button></div>');
    click('#x');
    click('#b');
    expect(sent).toEqual([]);
  });

  it('nothing from the recorder\u2019s own mark on the page', () => {
    html('<button id="go">Go</button>');
    click('#go');
    expect(document.getElementById('codoptic-recording-mark')).not.toBeNull();
    expect(sent).toEqual([{ kind: 'click', role: 'button', name: 'Go' }]);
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
