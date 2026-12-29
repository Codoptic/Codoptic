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
  const ROLES = ['button', 'link', 'checkbox', 'radio', 'combobox', 'listbox', 'option', 'menuitem', 'tab', 'switch'];
  const CHOICE_ROLES = ['checkbox', 'radio', 'combobox', 'listbox', 'option', 'switch'];
  /** Words that mark a password, a payment, a one-time code, a tax or ID number, or a secret. Any match and the step is refused. */
  const SECRET = /pass(word|code|phrase)?|passwd|\botp\b|one.?time|verif|2fa|security.?code|\bcvv|\bcvc|\bcvn|card|credit|debit|\bpin\b|\bssn\b|\btfn\b|\btax\b|\biban\b|\bbsb\b|account.?n|sort.?code|routing|secret|token|passport|licen[cs]e|social.?security|cc-|current-password|new-password/i;
  const KEYS = {
    page: ['kind', 'address'],
    click: ['kind', 'role', 'name'],
    choose: ['kind', 'role', 'name', 'choice'],
    fill: ['kind', 'label'],
  };

  /** The address of a page without its query string, fragment or user details. Null for anything that is not a web page. */
  function pageAddress(url) {
    try {
      const parsed = new URL(String(url));
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
      return `${parsed.origin}${parsed.pathname}`;
    } catch {
      return null;
    }
  }

  /**
   * A visible name, tidied and cut short. '' when there is none. Null when it looks like a secret or a personal detail
   * (an email address, or a run of six or more digits): the step is then dropped, never half kept.
   */
  function cleanName(value) {
    if (typeof value !== 'string') return '';
    const text = value.replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);
    if (!text) return '';
    if (SECRET.test(text) || (text.match(/\d/g) || []).length >= 6 || text.includes('@')) return null;
    return text;
  }

  /** One recorded step, checked. Returns null when anything is wrong with it, including a key that was never meant to be there. */
  function cleanStep(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const allowed = KEYS[raw.kind];
    if (!allowed || Object.keys(raw).some((key) => !allowed.includes(key))) return null;
    if (raw.kind === 'page') {
      const address = pageAddress(raw.address);
      return address ? { kind: 'page', address } : null;
    }
    if (raw.kind === 'fill') {
      const label = cleanName(raw.label);
      return label === null ? null : { kind: 'fill', label };
    }
    if (!ROLES.includes(raw.role)) return null;
    const name = cleanName(raw.name);
    if (name === null) return null;
    if (raw.kind === 'click') return { kind: 'click', role: raw.role, name };
    if (!CHOICE_ROLES.includes(raw.role)) return null;
    const choice = cleanName(raw.choice);
    if (choice === null) return null;
    return { kind: 'choose', role: raw.role, name, choice };
  }

  /**
   * Whether a field is never recorded at all, judged from its type and its words (name, id, label, placeholder and
   * autocomplete). Such a field gives no step: not even that it was filled in.
   */
  function fieldSkipped(field) {
    const type = String(field.type ?? '').toLowerCase();
    if (type === 'password' || type === 'hidden' || type === 'file') return true;
    if (field.hidden === true) return true;
    return [field.name, field.id, field.label, field.placeholder, field.autocomplete].some((text) => SECRET.test(String(text ?? '')));
  }

  return { NAME_MAX, ROLES, pageAddress, cleanName, cleanStep, fieldSkipped, SECRET };
});
