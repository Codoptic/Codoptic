import { createHmac, randomBytes } from 'node:crypto';
import { processShared } from '@/lib/processShared';

/**
 * A short mark of one waiting request's name and arguments, for the phone. A phone answer carries it back, so an approval
 * runs only for the request the person was shown. Keyed with a secret that stays in this process, so the mark cannot be
 * checked against a guessed command, and it shows nothing of the arguments themselves.
 */
const key = processShared('needsYou.fingerprint', () => ({ value: randomBytes(32) }));

/** JSON with the keys sorted, so the same arguments always give the same text. */
function sorted(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(sorted).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((name) => `${JSON.stringify(name)}:${sorted(record[name])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export function argumentsFingerprint(call: { name: string; input: unknown }): string {
  return createHmac('sha256', key.value).update(sorted({ name: call.name, input: call.input })).digest('base64url').slice(0, 32);
}
