/**
 * Whether a read of a page in Tic's browser may leave out `private: true`. A page is public only when it was reached by an
 * https address that a search or a page listed, the site had no session before that visit, nothing was typed on the site in
 * this browser profile, and the page shows no field to type in and no account or sign-in control. Each test is about what the
 * browser holds, never about the page's own words: a line on a page that says it is public changes nothing. Anything
 * uncertain counts as private. Untrusted stays true for every page, whatever this says.
 */

export interface PublicRead {
  /** Reached by an address a search or a page listed, as written. */
  listed: boolean;
  /** The address is https. */
  https: boolean;
  /** The page is still the one that visit reached (its address without a fragment). */
  unchanged: boolean;
  /** No session-like cookie for the site existed before that visit. */
  noSessionBefore: boolean;
  /** Nothing typed into this site in this profile, and no field to type in or account control on the page. */
  quiet: boolean;
}

export function isPublicRead(facts: PublicRead): boolean {
  return facts.listed && facts.https && facts.unchanged && facts.noSessionBefore && facts.quiet;
}

export interface CookieFact {
  name: string;
  httpOnly: boolean;
  /** Seconds since the epoch; -1 or missing for a cookie that ends with the visit. */
  expires?: number;
}

const SESSION_NAME = /sess|auth|token|\bsid\b|login|logged|user|account|remember|csrf|jwt|passwd|password/i;

/** True when a cookie that could carry a session existed. Cookies that could not be read count as existing. */
export function hasSessionCookie(cookies: readonly CookieFact[] | null): boolean {
  if (cookies === null) return true;
  return cookies.some((cookie) => cookie.httpOnly || cookie.expires === undefined || cookie.expires < 0 || SESSION_NAME.test(cookie.name));
}

const NOT_TYPED = new Set(['hidden', 'checkbox', 'radio', 'submit', 'button', 'image', 'reset', 'range', 'color', 'file']);
const TYPING_ROLES = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton']);

/** A field a person could type into, as the page shows it. */
export function hasTypedFields(inputs: ReadonlyArray<{ type: string }>, controls: ReadonlyArray<{ role: string }>): boolean {
  return inputs.some((input) => !NOT_TYPED.has(input.type.toLowerCase())) || controls.some((control) => TYPING_ROLES.has(control.role));
}

const ACCOUNT = /\b(sign[ -]?in|log[ -]?in|sign[ -]?out|log[ -]?out|log[ -]?off|my account|account|profile|register|sign[ -]?up|password)\b|\/(?:account|login|signin|sign-in|logout|signout)(?:[/?#]|$)/i;

/** A control that signs the person in or out, or leads to their account. */
export function hasAccountControl(controls: ReadonlyArray<{ name?: string; href?: string }>): boolean {
  return controls.some((control) => ACCOUNT.test(`${control.name ?? ''} ${control.href ?? ''}`));
}
