import { describe, expect, it } from 'vitest';
import { webAddress } from '../webAddress';

describe('webAddress', () => {
  it('keeps only http and https addresses, as given', () => {
    expect(webAddress('  https://a.test/report ')).toBe('https://a.test/report');
    expect(webAddress('http://a.test')).toBe('http://a.test');
    expect(webAddress('javascript:void(0)')).toBeNull();
    expect(webAddress('JavaScript:alert(1)')).toBeNull();
    expect(webAddress('data:text/html,<b>x</b>')).toBeNull();
    expect(webAddress('file:///etc/passwd')).toBeNull();
    expect(webAddress('not a url')).toBeNull();
    expect(webAddress('')).toBeNull();
    expect(webAddress(undefined)).toBeNull();
  });
});
