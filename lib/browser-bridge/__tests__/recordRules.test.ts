/** What a recording may keep: the same rules run in the extension (extensions/browser/redact.js) and on the server. */
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cleanName, cleanStep, fieldPrivacy, pageAddress } from '../recordRules';

const extension = createRequire(import.meta.url)(path.join(process.cwd(), 'extensions/browser/redact.js')) as {
  cleanStep: (raw: unknown) => unknown;
  pageAddress: (url: unknown) => string | null;
  cleanName: (value: unknown) => string | null;
  fieldPrivacy: (field: Record<string, unknown>) => string | null;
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
    for (const bad of ['Password', 'Enter your one-time code', 'Card number', 'Credit card', 'CVV', 'Show password', 'access token', 'jane@example.com', 'Order 4421 98765', 'Tax file number', 'IBAN']) {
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
  it('a step that carries a typed value, whatever the key is called, is a placeholder', () => {
    expect(cleanStep({ kind: 'fill', label: 'Client name', value: 'Jane Smith' })).toEqual({ kind: 'skipped' });
    expect(cleanStep({ kind: 'click', role: 'button', name: 'Save', value: 'x' })).toEqual({ kind: 'skipped' });
  });
  it('refuses unknown kinds, roles and shapes', () => {
    expect(cleanStep({ kind: 'type', label: 'x' })).toBeNull();
    expect(cleanStep({ kind: 'click', role: 'textbox', name: 'Name' })).toBeNull();
    expect(cleanStep({ kind: 'choose', role: 'button', name: 'Go', choice: 'x' })).toBeNull();
    expect(cleanStep(['page'])).toBeNull();
    expect(cleanStep(null)).toBeNull();
  });
  it('a click or fill whose name looks like a secret is a placeholder', () => {
    expect(cleanStep({ kind: 'click', role: 'button', name: 'Show password' })).toEqual({ kind: 'skipped' });
    expect(cleanStep({ kind: 'fill', label: 'Verification code' })).toEqual({ kind: 'skipped' });
  });
});

describe('words that only look like a secret are not dropped', () => {
  it.each(['Discard', 'Passenger', 'Compass', 'Dashboard card', 'Verify address', 'Credit note', 'Pin this post', 'Account name', 'Postcode'])('keeps "%s"', (name) => {
    expect(cleanName(name)).toBe(name);
  });
  it('still drops real secrets as whole words', () => {
    for (const bad of ['Show password', 'Enter the one-time code', 'Card number', 'Credit card', 'CVV', 'Account number', 'Sort code', 'API key']) {
      expect(cleanName(bad), bad).toBeNull();
    }
  });
});

describe('a step that looks private is left as a placeholder, never silently gone', () => {
  it('a private click or fill becomes a skipped step with no words in it', () => {
    expect(cleanStep({ kind: 'click', role: 'button', name: 'Show password' })).toEqual({ kind: 'skipped' });
    expect(cleanStep({ kind: 'fill', label: 'Verification code' })).toEqual({ kind: 'skipped' });
  });
  it('a step that carries a typed value becomes a skipped step, without the value', () => {
    expect(cleanStep({ kind: 'fill', label: 'Client name', value: 'Jane Smith' })).toEqual({ kind: 'skipped' });
    expect(JSON.stringify(cleanStep({ kind: 'fill', label: 'Client name', text: 'Jane Smith' }))).not.toContain('Jane');
  });
  it('unknown kinds and malformed steps are still refused outright', () => {
    expect(cleanStep({ kind: 'type', label: 'x' })).toBeNull();
    expect(cleanStep(['page'])).toBeNull();
    expect(cleanStep(null)).toBeNull();
  });
});

describe('fields never recorded by their words', () => {
  it('classes hidden fields as hidden (no step at all), and the rest as private (a placeholder)', () => {
    expect(fieldPrivacy({ type: 'hidden', name: 'csrf' })).toBe('hidden');
    expect(fieldPrivacy({ type: 'text', hidden: true, label: 'Notes' })).toBe('hidden');
    expect(fieldPrivacy({ type: 'password', label: 'Your details' })).toBe('private');
    expect(fieldPrivacy({ type: 'file' })).toBe('private');
    expect(fieldPrivacy({ type: 'text', autocomplete: 'cc-number', label: 'Number' })).toBe('private');
    expect(fieldPrivacy({ type: 'text', autocomplete: 'one-time-code', label: 'Code' })).toBe('private');
    expect(fieldPrivacy({ type: 'text', name: 'card_number', label: 'Number' })).toBe('private');
    expect(fieldPrivacy({ type: 'text', label: 'Client name' })).toBeNull();
    expect(fieldPrivacy({ type: 'text', label: 'Postcode' })).toBeNull();
    expect(fieldPrivacy({ type: 'text', label: 'Passenger name' })).toBeNull();
  });
});

describe('the extension and the server apply the same rules', () => {
  const pages = ['https://example.com/a?x=1#y', 'http://localhost:3000/b', 'chrome://settings', 'javascript:alert(1)', 'nope'];
  const names = ['Sign in', '  spaced\n name ', 'Password', 'jane@example.com', '123456', '', 'x'.repeat(120), 'Card number', 'Discard'];
  const steps: unknown[] = [
    ...pages.map((address) => ({ kind: 'page', address })),
    ...names.flatMap((name) => [
      { kind: 'click', role: 'button', name },
      { kind: 'choose', role: 'combobox', name, choice: name },
      { kind: 'fill', label: name },
    ]),
    { kind: 'fill', label: 'Client name', value: 'Jane' },
    { kind: 'click', role: 'textbox', name: 'Name' },
    { kind: 'skipped' },
    { kind: 'nope' },
  ];
  it.each(steps.map((step, index) => [index, step] as const))('case %i agrees', (_index, step) => {
    expect(cleanStep(step)).toEqual(extension.cleanStep(step));
  });
  it('agrees on names and addresses', () => {
    for (const name of names) expect(cleanName(name)).toEqual(extension.cleanName(name));
    for (const page of pages) expect(pageAddress(page)).toEqual(extension.pageAddress(page));
  });
  it('agrees on field privacy', () => {
    const fields = [{ type: 'password' }, { type: 'text', label: 'Postcode' }, { type: 'text', autocomplete: 'cc-csc' }, { type: 'hidden' }];
    for (const field of fields) expect(fieldPrivacy(field)).toBe(extension.fieldPrivacy(field));
  });
});

/** One table, run against both copies: a token in the path is replaced, a readable slug or a short id is kept. */
const ADDRESSES: Array<[string, string | null]> = [
  ['https://app.example.com/reset/3f9a8b2c1d4e5f6a7b8c9d0e1f2a3b4c', 'https://app.example.com/reset/{token}'],
  ['https://app.example.com/magic-login/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.SflKxwRJSMeKKF2QT4fw', 'https://app.example.com/magic-login/{token}'],
  ['https://app.example.com/invite/0b7e7f2a-7c1d-4e8a-9f3b-2d6c5a4b3e21', 'https://app.example.com/invite/{token}'],
  ['https://app.example.com/verify/Xk29fLq8ZrT3vBn7', 'https://app.example.com/verify/{token}'],
  ['https://app.example.com/verify/Xk29fLq8ZrT3vBn7/confirm', 'https://app.example.com/verify/{token}/confirm'],
  ['https://shop.example.com/orders/12345/items/help-centre', 'https://shop.example.com/orders/12345/items/help-centre'],
  ['https://shop.example.com/products/blue-cotton-shirt-2026', 'https://shop.example.com/products/blue-cotton-shirt-2026'],
  ['https://example.com/a?token=abc#frag', 'https://example.com/a'],
  ['https://example.com/', 'https://example.com/'],
  ['ftp://example.com/a', null],
];

describe('a token in the path is not kept, on both copies', () => {
  it.each(ADDRESSES)('%s', (input, expected) => {
    expect(pageAddress(input)).toBe(expected);
    expect(extension.pageAddress(input)).toBe(expected);
  });
});
