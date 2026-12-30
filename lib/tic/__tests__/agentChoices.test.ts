import { describe, expect, it } from 'vitest';
import { agreeRequest } from '../../../components/tic/ChooseRecipients';

describe('the who-to-email form', () => {
  it('turns the form into a chat request, one name per address', () => {
    expect(agreeRequest('Invoice totals', 'priya@example.com, ops@example.com', 2, '2027-03-31')).toBe(
      'Agree that Invoice totals may email priya@example.com, ops@example.com, up to 2 a day, until 2027-03-31.',
    );
  });
  it('makes no request without an address', () => {
    expect(agreeRequest('Invoice totals', '  ', 1, '2027-03-31')).toBe('');
  });
});
