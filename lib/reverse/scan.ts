import { redactSecretText } from '@/lib/security/secrets';
import { DEFAULT_LIMITS, type ReadLimits } from './limits';

/** A refusal with a reason the person can read. Thrown by readers, caught by the extraction. */
export class ReverseRefusal extends Error {}

export interface Fact {
  kind: string;
  /** file and line, file and offset, or archive member path */
  where: string;
  /** Text as read, redacted and clipped. Claims must quote from it. */
  quote: string;
  /** Identity used when comparing two targets. Defaults to value, then quote. */
  key?: string;
  value?: string;
  /** How it was read, e.g. "js: route scan". */
  how: string;
}

export interface Member {
  path: string;
  size: number;
}

export interface Skip {
  path: string;
  reason: string;
}

/** A package.json of the target's own code (not a library), kept to name the app. */
export interface AppManifest {
  path: string;
  name: string;
  version: string;
  main?: string;
  deps: string[];
}

/**
 * Most facts of each kind in one extraction. Members and libraries are listed for orientation; strings and
 * behaviour are capped so that none of them can use up the whole budget.
 */
export const KIND_CAPS: Record<string, number> = {
  member: 1500,
  library: 1000,
  route: 400,
  endpoint: 400,
  har_endpoint: 300,
  address: 200,
  string: 300,
  storage: 150,
  flag: 150,
  event: 150,
  module: 300,
  version: 200,
  dependency: 300,
  locked_version: 300,
  package: 200,
  licence: 100,
  sourcemap: 50,
  sourcemap_source: 500,
  plist_key: 300,
  db_object: 200,
  db_column: 300,
  har_shape: 150,
  har_request_shape: 150,
  html_ref: 200,
  css_ref: 200,
  css_font: 50,
  css_var: 100,
  secret: 200,
};
const DEFAULT_KIND_CAP = 200;

/** Everything one extraction collected, plus its running budgets. Plain data, so it can cross a process boundary. */
export interface Scan {
  limits: ReadLimits;
  bytesLeft: number;
  facts: Fact[];
  members: Member[];
  skipped: Skip[];
  notes: string[];
  kindCounts: Record<string, number>;
  /** Kinds that reached their cap, so the overview can say so. */
  cappedKinds: string[];
  manifests: AppManifest[];
}

export function newScan(limits: ReadLimits = DEFAULT_LIMITS): Scan {
  return {
    limits,
    bytesLeft: limits.maxRunBytes,
    facts: [],
    members: [],
    skipped: [],
    notes: [],
    kindCounts: {},
    cappedKinds: [],
    manifests: [],
  };
}

/** Charges bytes against the run budget; refuses once it is spent. */
export function spend(scan: Scan, bytes: number): void {
  if (bytes > scan.bytesLeft) throw new ReverseRefusal(`the run reached its read limit of ${scan.limits.maxRunBytes} bytes`);
  scan.bytesLeft -= bytes;
}

export function clip(text: string, max: number): string {
  const single = text.replace(/\s+/g, ' ').trim();
  return single.length > max ? `${single.slice(0, max - 1)}…` : single;
}

/**
 * Adds one fact, unless its kind is at its cap or the run is full. A line holding a credential is kept as a
 * `secret` fact that names only its location: the value is never stored, shown or quoted.
 */
export function addFact(
  scan: Scan,
  input: { kind: string; where: string; text: string; how: string; key?: string; value?: string },
): void {
  const redacted = redactSecretText(input.text);
  const secret = redacted !== input.text;
  const kind = secret ? 'secret' : input.kind;
  const cap = KIND_CAPS[kind] ?? DEFAULT_KIND_CAP;
  const count = scan.kindCounts[kind] ?? 0;
  if (scan.facts.length >= scan.limits.maxFacts || count >= cap) {
    if (!scan.cappedKinds.includes(kind)) scan.cappedKinds.push(kind);
    return;
  }
  scan.kindCounts[kind] = count + 1;
  if (secret) {
    scan.facts.push({ kind, where: input.where, quote: clip(redacted, scan.limits.maxQuote), value: 'credential-like text (value not shown)', how: input.how });
    return;
  }
  scan.facts.push({
    kind,
    where: input.where,
    quote: clip(input.text, scan.limits.maxQuote),
    key: input.key,
    value: input.value === undefined ? undefined : clip(input.value, scan.limits.maxQuote),
    how: input.how,
  });
}

export function skip(scan: Scan, path: string, reason: string): void {
  scan.skipped.push({ path, reason });
}
