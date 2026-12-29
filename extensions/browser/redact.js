/**
 * What "Show Tic how" may keep from a recording. The extension checks each step here before it leaves the browser, and
 * Codoptic checks it again on the server (lib/browser-bridge/recordRules.ts holds the same rules; its test compares the two).
 * A step is only: a page address without its query or fragment, a click, a choice, or a field filled in by its label.
 * Typed values are never a key here, so a step that carries one is refused whole.
 */
(function (root, factory) {
  const rules = factory();
  if (typeof module === 'object' && module.exports) module.exports = rules;
  else root.CodopticRedact = rules;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const NAME_MAX = 80;
  const ROLES = ['button', 'link', 'checkbox', 'radio', 'combobox', 'listbox', 'option', 'menuitem', 'tab', 'switch', 'row', 'listitem', 'article'];
  const CHOICE_ROLES = ['checkbox', 'radio', 'combobox', 'listbox', 'option', 'switch'];
  /** Whole phrases that mean a secret, a payment, a one-time code or an ID number when they are a visible name. */
  const SECRET = /\b(passwords?|passcodes?|passphrases?|one[- ]?time (?:codes?|passwords?)|otp|verification codes?|security codes?|cvv|cvc|cvn|card numbers?|credit card|debit card|card expiry|expiry date|pin (?:number|code)|ssn|tfn|tax file numbers?|iban|bsb|account numbers?|sort codes?|routing numbers?|secrets?|api keys?|access tokens?|bearer tokens?|passports?|social security|licen[cs]e numbers?)\b/i;
  /** Field attributes are judged more strictly: a word is a whole token, so "Postcode" is kept and "card_number" is not. */
  const FIELD_WORDS = /(^|[^a-z])(pass|passwd|password|pwd|passcode|otp|pin|cvv|cvc|cvn|ssn|tfn|iban|bsb|token|secret|card|cc|code|verification|tax|routing|sortcode|passport|licen[cs]e)(?=[^a-z]|$)/i;
  const AUTOCOMPLETE_SECRET = /(^|\s)(cc-[a-z-]*|one-time-code|current-password|new-password)(?=\s|$)/i;
  const KEYS = {
    page: ['kind', 'address'],
    click: ['kind', 'role', 'name'],
    choose: ['kind', 'role', 'name', 'choice'],
    fill: ['kind', 'label'],
    skipped: ['kind'],
  };

  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const JWT = /^eyJ[\w-]*\.[\w-]*\.[\w-]*$/;
  const safeDecode = (value) => { try { return decodeURIComponent(value); } catch { return value; } };
  /**
   * A path segment that is a credential, not a name: a UUID, a JSON web token, or one run of letters and digits that is long
   * (a reset, magic-login or invite key). Readable slugs and short numeric ids are kept.
   */
  function isTokenSegment(segment) {
    const s = safeDecode(segment);
    if (/^\d{1,10}$/.test(s)) return false;
    if (UUID.test(s) || JWT.test(s)) return true;
    if (/[-_.]/.test(s)) return false;
    return (s.length >= 16 && /[A-Za-z]/.test(s) && /\d/.test(s)) || s.length >= 24;
  }

  /** The address of a page without its query string, fragment or user details. Null for anything that is not a web page. */
  function pageAddress(url) {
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
  function cleanName(value) {
    if (typeof value !== 'string') return '';
    const text = value.replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);
    if (!text) return '';
    if (SECRET.test(text) || (text.match(/\d/g) || []).length >= 6 || text.includes('@')) return null;
    return text;
  }

  /** One recorded step, checked. Null for anything that is not a step at all. Private-looking or unexpected keys become `skipped`. */
  function cleanStep(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const allowed = KEYS[raw.kind];
    if (!allowed) return null;
    if (Object.keys(raw).some((key) => !allowed.includes(key))) return { kind: 'skipped' };
    if (raw.kind === 'skipped') return { kind: 'skipped' };
    if (raw.kind === 'page') {
      const address = pageAddress(raw.address);
      return address ? { kind: 'page', address } : null;
    }
    if (raw.kind === 'fill') {
      const label = cleanName(raw.label);
      return label === null ? { kind: 'skipped' } : { kind: 'fill', label };
    }
    if (!ROLES.includes(raw.role)) return null;
    const name = cleanName(raw.name);
    if (name === null) return { kind: 'skipped' };
    if (raw.kind === 'click') return { kind: 'click', role: raw.role, name };
    if (!CHOICE_ROLES.includes(raw.role)) return null;
    const choice = cleanName(raw.choice);
    if (choice === null) return { kind: 'skipped' };
    return { kind: 'choose', role: raw.role, name, choice };
  }

  /** 'hidden': no step at all. 'private': a placeholder step. Null: an ordinary field. */
  function fieldPrivacy(field) {
    const type = String(field.type ?? '').toLowerCase();
    if (type === 'hidden' || field.hidden === true) return 'hidden';
    if (type === 'password' || type === 'file') return 'private';
    if (AUTOCOMPLETE_SECRET.test(String(field.autocomplete ?? ''))) return 'private';
    return [field.name, field.id, field.label, field.placeholder].some((text) => FIELD_WORDS.test(String(text ?? ''))) ? 'private' : null;
  }

  return { NAME_MAX, ROLES, pageAddress, isTokenSegment, cleanName, cleanStep, fieldPrivacy, SECRET };
});
