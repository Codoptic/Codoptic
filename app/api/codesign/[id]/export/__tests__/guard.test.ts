import { describe, expect, it } from 'vitest';
import { isAllowedRequest } from '../guard';

describe('the export browser guard', () => {
  it('lets only inline data, blob and about addresses load', () => {
    expect(isAllowedRequest('data:image/png;base64,AAAA')).toBe(true);
    expect(isAllowedRequest('blob:http://localhost/1')).toBe(true);
    expect(isAllowedRequest('about:blank')).toBe(true);
  });

  it('refuses web, local file and other addresses', () => {
    expect(isAllowedRequest('https://example.com/cat.png')).toBe(false);
    expect(isAllowedRequest('http://127.0.0.1:3230/api/codesign')).toBe(false);
    expect(isAllowedRequest('file:///Users/someone/.codoptic/state')).toBe(false);
    expect(isAllowedRequest('ws://example.com')).toBe(false);
  });
});
