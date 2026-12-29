/** What a recording may keep: the same rules run in the extension (extensions/browser/redact.js) and on the server. */
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cleanName, cleanStep, fieldSkipped, pageAddress } from '../recordRules';

const extension = createRequire(import.meta.url)(path.join(process.cwd(), 'extensions/browser/redact.js')) as {
  cleanStep: (raw: unknown) => unknown;
  pageAddress: (url: unknown) => string | null;
  cleanName: (value: unknown) => string | null;
  fieldSkipped: (field: Record<string, unknown>) => boolean;
};

describe('page addresses', () => {
  it('keeps the address and drops the query string, fragment and user details', () => {
    expect(pageAddress('https://shop.example.com/cart/review?token=abc123&card=4111#pay')).toBe('https://shop.example.com/cart/review');
    expect(pageAddress('https://user:secret@example.com/a/b?x=1')).toBe('https://example.com/a/b');
  });
  it('gives nothing for a page that is not web', () => {
    expect(pageAddress('file:///Users/me/secret.txt')).toBeNull();
    expect(pageAddress('chrome://settings?x=1')).toBeNull();
    expect(pageAddress('not a url')).toBeNull();
  });
});

describe('visible names', () => {
  it('tidies spacing and cuts long names', () => {
    expect(cleanName('  Sign\n   in  ')).toBe('Sign in');
    expect(cleanName('x'.repeat(200))).toHaveLength(80);
    expect(cleanName('')).toBe('');
  });
  it('refuses secrets, one-time codes, payment words, emails and long digit runs', () => {
    for (const bad of ['Password', 'Enter your one-time code', 'Card number', 'Credit card', 'CVV', 'Show password', 'Token', 'jane@example.com', 'Order 4421 98765', 'Tax file number', 'IBAN']) {
      expect(cleanName(bad), bad).toBeNull();
    }
  });
});

describe('a recorded step is only what it is allowed to be', () => {
  it('keeps a page, a click, a choice and a filled field by its label', () => {
    expect(cleanStep({ kind: 'page', address: 'https://example.com/a?b=1' })).toEqual({ kind: 'page', address: 'https://example.com/a' });
    expect(cleanStep({ kind: 'click', role: 'button', name: 'Save' })).toEqual({ kind: 'click', role: 'button', name: 'Save' });
    expect(cleanStep({ kind: 'choose', role: 'combobox', name: 'Plan', choice: 'Pro' })).toEqual({ kind: 'choose', role: 'combobox', name: 'Plan', choice: 'Pro' });
    expect(cleanStep({ kind: 'fill', label: 'Client name' })).toEqual({ kind: 'fill', label: 'Client name' });
  });
  it('refuses a step that carries a typed value, whatever the key is called', () => {
    expect(cleanStep({ kind: 'fill', label: 'Client name', value: 'Jane Smith' })).toBeNull();
    expect(cleanStep({ kind: 'fill', label: 'Client name', text: 'Jane Smith' })).toBeNull();
    expect(cleanStep({ kind: 'click', role: 'button', name: 'Save', value: 'x' })).toBeNull();
  });
  it('refuses unknown kinds, roles and shapes', () => {
    expect(cleanStep({ kind: 'type', label: 'x' })).toBeNull();
    expect(cleanStep({ kind: 'click', role: 'textbox', name: 'Name' })).toBeNull();
    expect(cleanStep({ kind: 'choose', role: 'button', name: 'Go', choice: 'x' })).toBeNull();
    expect(cleanStep(['page'])).toBeNull();
    expect(cleanStep(null)).toBeNull();
  });
  it('drops a click or fill whose name looks like a secret', () => {
    expect(cleanStep({ kind: 'click', role: 'button', name: 'Show password' })).toBeNull();
    expect(cleanStep({ kind: 'fill', label: 'Verification code' })).toBeNull();
  });
});

describe('fields never recorded at all', () => {
  it('skips password, hidden and file fields, and anything named like a secret or payment', () => {
    expect(fieldSkipped({ type: 'password', label: 'Pass' })).toBe(true);
    expect(fieldSkipped({ type: 'hidden', name: 'csrf' })).toBe(true);
    expect(fieldSkipped({ type: 'file' })).toBe(true);
    expect(fieldSkipped({ type: 'text', hidden: true, label: 'Notes' })).toBe(true);
    expect(fieldSkipped({ type: 'text', autocomplete: 'cc-number', label: 'Number' })).toBe(true);
    expect(fieldSkipped({ type: 'text', autocomplete: 'one-time-code', label: 'Code' })).toBe(true);
    expect(fieldSkipped({ type: 'text', name: 'card_number', label: 'Number' })).toBe(true);
    expect(fieldSkipped({ type: 'text', label: 'Client name' })).toBe(false);
    expect(fieldSkipped({ type: 'text', label: 'Postcode' })).toBe(false);
  });
});

describe('the extension and the server apply the same rules', () => {
  const pages = ['https://example.com/a?x=1#y', 'http://localhost:3000/b', 'chrome://settings', 'javascript:alert(1)', 'nope'];
  const names = ['Sign in', '  spaced\n name ', 'Password', 'jane@example.com', '123456', '', 'x'.repeat(120), 'Card number'];
  const steps: unknown[] = [
    ...pages.map((address) => ({ kind: 'page', address })),
    ...names.flatMap((name) => [
      { kind: 'click', role: 'button', name },
      { kind: 'choose', role: 'combobox', name, choice: name },
      { kind: 'fill', label: name },
    ]),
    { kind: 'fill', label: 'Client name', value: 'Jane' },
    { kind: 'click', role: 'textbox', name: 'Name' },
    { kind: 'nope' },
  ];
  it.each(steps.map((step, index) => [index, step] as const))('case %i agrees', (_index, step) => {
    expect(cleanStep(step)).toEqual(extension.cleanStep(step));
  });
  it('agrees on names and addresses', () => {
    for (const name of names) expect(cleanName(name)).toEqual(extension.cleanName(name));
    for (const page of pages) expect(pageAddress(page)).toEqual(extension.pageAddress(page));
  });
  it('agrees on field skipping', () => {
    const fields = [{ type: 'password' }, { type: 'text', label: 'Postcode' }, { type: 'text', autocomplete: 'cc-csc' }];
    for (const field of fields) expect(fieldSkipped(field)).toBe(extension.fieldSkipped(field));
  });
});
