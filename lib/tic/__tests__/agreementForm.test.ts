import { describe, expect, it } from 'vitest';
import { agreementEnd, resolveAgreementEnd, labelOfEnd } from '../agents/agreementEnd';
import { checkAgreementForm, defaultUntil, NO_SENDING_WORDS, serversChanged, type FormInput } from '../agents/agreementForm';

const SYDNEY = 'Australia/Sydney';
const NOW = Date.parse('2026-12-31T10:00:00+11:00');
const base: FormInput = { name: 'Weekly numbers', addresses: 'sam@example.com', daily: 1, until: '2027-01-30', now: NOW, zone: SYDNEY, dailyMax: 3 };

describe('the agreement form', () => {
  it('starts with a last day 30 days on, from today in the person’s zone', () => {
    expect(defaultUntil(NOW, SYDNEY)).toBe('2027-01-30');
  });

  it('accepts a sensible request and writes words the engine reads back to the same last day', () => {
    const checked = checkAgreementForm(base);
    expect(checked.problems).toEqual([]);
    expect(checked.text).toBe('Agree that Weekly numbers may email sam@example.com, up to 1 a day, until 2027-01-30.');
    const read = resolveAgreementEnd({ until: '2027-01-30' }, NOW, SYDNEY);
    expect(read).toMatchObject({ ok: true, label: '30 January 2027' });
    if (read.ok) expect(labelOfEnd(read.endsAt, SYDNEY)).toBe(labelOfEnd(agreementEnd(NOW, 30, SYDNEY).endsAt, SYDNEY));
  });

  it('refuses a last day in the past, and one beyond the longest period', () => {
    expect(checkAgreementForm({ ...base, until: '2026-12-30' }).problems).toEqual(['The last day cannot be in the past. Pick today or later.']);
    const tooLate = checkAgreementForm({ ...base, until: '2028-01-30' });
    expect(tooLate.problems[0]).toMatch(/longest agreement is 365 days/);
    expect(tooLate.text).toBe('');
    expect(checkAgreementForm({ ...base, until: '2027-12-31' }).problems).toEqual([]);
  });

  it('checks each address as it is typed, with a plain line for each one that is wrong', () => {
    const checked = checkAgreementForm({ ...base, addresses: 'sam@example.com, priya@example' });
    expect(checked.problems).toEqual(['“priya@example” is not an email address. Check it, such as priya@example.com.']);
    expect(checked.text).toBe('');
    expect(checkAgreementForm({ ...base, addresses: '' }).problems).toEqual(['Add at least one email address.']);
  });

  it('allows no more a day than the engine accepts', () => {
    expect(checkAgreementForm({ ...base, daily: 4 }).problems).toEqual(['The daily count must be from 1 to 3.']);
    expect(checkAgreementForm({ ...base, daily: 0 }).problems).toEqual(['The daily count must be from 1 to 3.']);
    expect(checkAgreementForm({ ...base, daily: 3 }).problems).toEqual([]);
  });
});

describe('the words beside a blocked agreement', () => {
  it('says what to do, in plain words, when the agent cannot email anyone yet', () => {
    expect(NO_SENDING_WORDS).toMatch(/cannot email anyone yet/);
    expect(NO_SENDING_WORDS).toMatch(/Ask Tic in chat/);
    expect(NO_SENDING_WORDS).not.toMatch(/—/);
  });
});

describe('the server choice', () => {
  it('counts a change only when the set differs, whatever the order', () => {
    expect(serversChanged(['a', 'b'], ['b', 'a'])).toBe(false);
    expect(serversChanged(['a'], ['a', 'b'])).toBe(true);
    expect(serversChanged(['a', 'b'], ['a'])).toBe(true);
    expect(serversChanged([], [])).toBe(false);
  });
});
