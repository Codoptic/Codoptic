/**
 * What "Show Tic how" may keep from a recording, checked on the server again after the browser extension checked it.
 * This is the same rule set as extensions/browser/redact.js; recordRules.test.ts runs both over the same cases so they cannot drift.
 * A step is only a page address without its query or fragment, a click, a choice, or a field filled in by its label.
 */
export const NAME_MAX = 80;
export const RECORDED_STEPS_MAX = 150;

export type RecordedStep =
  | { kind: 'page'; address: string }
  | { kind: 'click'; role: string; name: string }
  | { kind: 'choose'; role: string; name: string; choice: string }
  | { kind: 'fill'; label: string };

const ROLES = ['button', 'link', 'checkbox', 'radio', 'combobox', 'listbox', 'option', 'menuitem', 'tab', 'switch'];
const CHOICE_ROLES = ['checkbox', 'radio', 'combobox', 'listbox', 'option', 'switch'];
/** Words that mark a password, a payment, a one-time code, a tax or ID number, or a secret. Any match and the step is refused. */
export const SECRET = /pass(word|code|phrase)?|passwd|\botp\b|one.?time|verif|2fa|security.?code|\bcvv|\bcvc|\bcvn|card|credit|debit|\bpin\b|\bssn\b|\btfn\b|\btax\b|\biban\b|\bbsb\b|account.?n|sort.?code|routing|secret|token|passport|licen[cs]e|social.?security|cc-|current-password|new-password/i;
const KEYS: Record<RecordedStep['kind'], readonly string[]> = {
  page: ['kind', 'address'],
  click: ['kind', 'role', 'name'],
  choose: ['kind', 'role', 'name', 'choice'],
  fill: ['kind', 'label'],
};

/** The address of a page without its query string, fragment or user details. Null for anything that is not a web page. */
export function pageAddress(url: unknown): string | null {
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
 * (an email address, or six or more digits): the step is then dropped, never half kept.
 */
export function cleanName(value: unknown): string | null {
  if (typeof value !== 'string') return '';
  const text = value.replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);
  if (!text) return '';
  if (SECRET.test(text) || (text.match(/\d/g) ?? []).length >= 6 || text.includes('@')) return null;
  return text;
}

/** One recorded step, checked. Null when anything is wrong, including a key that was never meant to be there (such as a typed value). */
export function cleanStep(raw: unknown): RecordedStep | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  const kind = value.kind;
  if (typeof kind !== 'string' || !(kind in KEYS)) return null;
  const allowed = KEYS[kind as RecordedStep['kind']];
  if (Object.keys(value).some((key) => !allowed.includes(key))) return null;
  if (kind === 'page') {
    const address = pageAddress(value.address);
    return address ? { kind: 'page', address } : null;
  }
  if (kind === 'fill') {
    const label = cleanName(value.label);
    return label === null ? null : { kind: 'fill', label };
  }
  if (typeof value.role !== 'string' || !ROLES.includes(value.role)) return null;
  const name = cleanName(value.name);
  if (name === null) return null;
  if (kind === 'click') return { kind: 'click', role: value.role, name };
  if (!CHOICE_ROLES.includes(value.role)) return null;
  const choice = cleanName(value.choice);
  if (choice === null) return null;
  return { kind: 'choose', role: value.role, name, choice };
}

/** Whether a field is never recorded, judged from its type and its words. Such a field gives no step at all. */
export function fieldSkipped(field: { type?: unknown; hidden?: unknown; name?: unknown; id?: unknown; label?: unknown; placeholder?: unknown; autocomplete?: unknown }): boolean {
  const type = String(field.type ?? '').toLowerCase();
  if (type === 'password' || type === 'hidden' || type === 'file') return true;
  if (field.hidden === true) return true;
  return [field.name, field.id, field.label, field.placeholder, field.autocomplete].some((text) => SECRET.test(String(text ?? '')));
}
