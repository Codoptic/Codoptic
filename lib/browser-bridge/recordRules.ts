/**
 * What "Show Tic how" may keep from a recording, checked on the server again after the browser extension checked it.
 * This is the same rule set as extensions/browser/redact.js; recordRules.test.ts runs both over the same cases so they cannot drift.
 * A step is a page address without its query or fragment, a click, a choice, a field filled in by its label, or a placeholder
 * that says a step was left out because it looked private. The placeholder never says what the step was.
 */
export const NAME_MAX = 80;
export const RECORDED_STEPS_MAX = 150;

export type RecordedStep =
  | { kind: 'page'; address: string }
  | { kind: 'click'; role: string; name: string }
  | { kind: 'choose'; role: string; name: string; choice: string }
  | { kind: 'fill'; label: string }
  | { kind: 'skipped' };

const ROLES = ['button', 'link', 'checkbox', 'radio', 'combobox', 'listbox', 'option', 'menuitem', 'tab', 'switch', 'row', 'listitem', 'article'];
const CHOICE_ROLES = ['checkbox', 'radio', 'combobox', 'listbox', 'option', 'switch'];
/** Whole phrases that mean a secret, a payment, a one-time code or an ID number when they are a visible name. */
export const SECRET = /\b(passwords?|passcodes?|passphrases?|one[- ]?time (?:codes?|passwords?)|otp|verification codes?|security codes?|cvv|cvc|cvn|card numbers?|credit card|debit card|card expiry|expiry date|pin (?:number|code)|ssn|tfn|tax file numbers?|iban|bsb|account numbers?|sort codes?|routing numbers?|secrets?|api keys?|access tokens?|bearer tokens?|passports?|social security|licen[cs]e numbers?)\b/i;
/** Field attributes are judged more strictly: a word is a whole token, so "Postcode" is kept and "card_number" is not. */
const FIELD_WORDS = /(^|[^a-z])(pass|passwd|password|pwd|passcode|otp|pin|cvv|cvc|cvn|ssn|tfn|iban|bsb|token|secret|card|cc|code|verification|tax|routing|sortcode|passport|licen[cs]e)(?=[^a-z]|$)/i;
const AUTOCOMPLETE_SECRET = /(^|\s)(cc-[a-z-]*|one-time-code|current-password|new-password)(?=\s|$)/i;
const KEYS: Record<RecordedStep['kind'], readonly string[]> = {
  page: ['kind', 'address'],
  click: ['kind', 'role', 'name'],
  choose: ['kind', 'role', 'name', 'choice'],
  fill: ['kind', 'label'],
  skipped: ['kind'],
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const JWT = /^eyJ[\w-]*\.[\w-]*\.[\w-]*$/;
const safeDecode = (value: string) => { try { return decodeURIComponent(value); } catch { return value; } };
/**
 * A path segment that is a credential, not a name: a UUID, a JSON web token, or one run of letters and digits that is long
 * (a reset, magic-login or invite key). Readable slugs and short numeric ids are kept.
 */
export function isTokenSegment(segment: string): boolean {
  const s = safeDecode(segment);
  if (/^\d{1,10}$/.test(s)) return false;
  if (UUID.test(s) || JWT.test(s)) return true;
  if (/[-_.]/.test(s)) return false;
  return (s.length >= 16 && /[A-Za-z]/.test(s) && /\d/.test(s)) || s.length >= 24;
}

/** The address of a page without its query string, fragment or user details. Null for anything that is not a web page. */
export function pageAddress(url: unknown): string | null {
  try {
    const parsed = new URL(String(url));
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const path = parsed.pathname.split('/').map((segment) => (segment && isTokenSegment(segment) ? '{token}' : segment)).join('/');
    return `${parsed.origin}${path}`;
  } catch {
    return null;
  }
}

/**
 * A visible name, tidied and cut short. '' when there is none. Null when it looks like a secret or a personal detail
 * (an email address, or six or more digits): the step then becomes a placeholder, never half kept.
 */
export function cleanName(value: unknown): string | null {
  if (typeof value !== 'string') return '';
  const text = value.replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);
  if (!text) return '';
  if (SECRET.test(text) || (text.match(/\d/g) ?? []).length >= 6 || text.includes('@')) return null;
  return text;
}

/**
 * One recorded step, checked. Null for anything that is not a step at all (an unknown kind, a bad shape, a role that is not
 * one of ours). A step that looks private, or carries a key that is not allowed (such as a typed value), becomes `skipped`.
 */
export function cleanStep(raw: unknown): RecordedStep | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  const kind = value.kind;
  if (typeof kind !== 'string' || !(kind in KEYS)) return null;
  const allowed = KEYS[kind as RecordedStep['kind']];
  if (Object.keys(value).some((key) => !allowed.includes(key))) return { kind: 'skipped' };
  if (kind === 'skipped') return { kind: 'skipped' };
  if (kind === 'page') {
    const address = pageAddress(value.address);
    return address ? { kind: 'page', address } : null;
  }
  if (kind === 'fill') {
    const label = cleanName(value.label);
    return label === null ? { kind: 'skipped' } : { kind: 'fill', label };
  }
  if (typeof value.role !== 'string' || !ROLES.includes(value.role)) return null;
  const name = cleanName(value.name);
  if (name === null) return { kind: 'skipped' };
  if (kind === 'click') return { kind: 'click', role: value.role, name };
  if (!CHOICE_ROLES.includes(value.role)) return null;
  const choice = cleanName(value.choice);
  if (choice === null) return { kind: 'skipped' };
  return { kind: 'choose', role: value.role, name, choice };
}

/**
 * How a field is treated, judged from its type and words. 'hidden': not on the page, so it gives no step at all.
 * 'private': a visible field that is not recorded by its words, so its step becomes a placeholder. Null: an ordinary field.
 */
export function fieldPrivacy(field: { type?: unknown; hidden?: unknown; name?: unknown; id?: unknown; label?: unknown; placeholder?: unknown; autocomplete?: unknown }): 'hidden' | 'private' | null {
  const type = String(field.type ?? '').toLowerCase();
  if (type === 'hidden' || field.hidden === true) return 'hidden';
  if (type === 'password' || type === 'file') return 'private';
  if (AUTOCOMPLETE_SECRET.test(String(field.autocomplete ?? ''))) return 'private';
  return [field.name, field.id, field.label, field.placeholder].some((text) => FIELD_WORDS.test(String(text ?? ''))) ? 'private' : null;
}
