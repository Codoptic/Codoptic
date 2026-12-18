import { describe, expect, it } from 'vitest';
import { API_TOKEN_COOKIE, extractToken, isAuthorised, safeEqual } from '../apiToken';

describe('api token', () => {
  it('compares in a length-aware constant-time way', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
    expect(safeEqual('', '')).toBe(true);
  });

  it('reads the token from a bearer header, the custom header or the cookie', () => {
    expect(extractToken({ authorization: 'Bearer tok-1' })).toBe('tok-1');
    expect(extractToken({ authorization: 'bearer   tok-2 ' })).toBe('tok-2');
    expect(extractToken({ tokenHeader: ' tok-3 ' })).toBe('tok-3');
    expect(extractToken({ cookie: `a=b; ${API_TOKEN_COOKIE}=tok-4; c=d` })).toBe('tok-4');
    expect(extractToken({})).toBe('');
  });

  it('rejects missing, wrong and empty tokens', () => {
    expect(isAuthorised({ authorization: 'Bearer secret' }, 'secret')).toBe(true);
    expect(isAuthorised({ cookie: `${API_TOKEN_COOKIE}=secret` }, 'secret')).toBe(true);
    expect(isAuthorised({ authorization: 'Bearer nope' }, 'secret')).toBe(false);
    expect(isAuthorised({}, 'secret')).toBe(false);
    expect(isAuthorised({ cookie: `${API_TOKEN_COOKIE}=` }, '')).toBe(false);
  });
});
