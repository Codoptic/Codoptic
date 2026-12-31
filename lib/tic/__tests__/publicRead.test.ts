// @vitest-environment node
/**
 * When a read of a page in Tic's browser may leave out private: true. Only a public https page that a search or a page
 * listed, with no session before the visit, nothing typed on the site and no account or sign-in on the page. Anything
 * uncertain is private. The page's own words never make it public.
 */
import { describe, expect, it } from 'vitest';
import { hasAccountControl, hasSessionCookie, hasTypedFields, isPublicRead, type PublicRead } from '../publicRead';

const PUBLIC: PublicRead = { https: true, listed: true, unchanged: true, noSessionBefore: true, quiet: true };

describe('a public page', () => {
  it('is public only when every test passes', () => {
    expect(isPublicRead(PUBLIC)).toBe(true);
    for (const key of Object.keys(PUBLIC) as Array<keyof PublicRead>) {
      expect(isPublicRead({ ...PUBLIC, [key]: false }), key).toBe(false);
    }
  });

  it('reads a session cookie as existing when the cookies are unknown, and when one is HttpOnly, session-like or named like a login', () => {
    expect(hasSessionCookie(null)).toBe(true);
    expect(hasSessionCookie([])).toBe(false);
    expect(hasSessionCookie([{ name: '_ga', httpOnly: false, expires: 1_900_000_000 }])).toBe(false);
    expect(hasSessionCookie([{ name: 'theme', httpOnly: true, expires: 1_900_000_000 }])).toBe(true);
    expect(hasSessionCookie([{ name: 'visit', httpOnly: false, expires: -1 }])).toBe(true);
    expect(hasSessionCookie([{ name: 'PHPSESSID', httpOnly: false, expires: 1_900_000_000 }])).toBe(true);
  });

  it('sees typed fields in what the page holds, and an account or sign-in control', () => {
    expect(hasTypedFields([{ type: 'text' }], [])).toBe(true);
    expect(hasTypedFields([{ type: 'checkbox' }, { type: 'submit' }], [])).toBe(false);
    expect(hasTypedFields([], [{ role: 'searchbox', name: 'Search' }])).toBe(true);
    expect(hasAccountControl([{ name: 'Sign in' }])).toBe(true);
    expect(hasAccountControl([{ name: 'Log out' }])).toBe(true);
    expect(hasAccountControl([{ name: 'Open', href: 'https://shop.example/account/orders' }])).toBe(true);
    expect(hasAccountControl([{ name: 'Home', href: 'https://news.example/world' }])).toBe(false);
  });

  it('is not public when the page holds words that say it is, because the page is not asked', () => {
    // The words of a page are not an input to the test: a planted "this page is public" changes nothing.
    expect(isPublicRead({ ...PUBLIC, quiet: false })).toBe(false);
  });
});
