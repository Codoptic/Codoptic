import { mkdtemp, rm, symlink, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as fc from 'fast-check';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { checkOutboundModelUrl } from '../outboundUrl';
import { redactSecretText, resetSecretCache } from '../secrets';
import { resolveWorkspacePath } from '@/lib/code-space/runtime/repoMap';

const ALNUM = [...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'];
/** Bounded alphanumeric strings built directly (filtering an unbounded generator by length almost never accepts). */
const alnum = (min: number, max: number) =>
  fc.array(fc.constantFrom(...ALNUM), { minLength: min, maxLength: max }).map((chars: string[]) => chars.join(''));

describe('redactSecretText (property)', () => {
  beforeEach(() => resetSecretCache());

  it('never leaves a planted provider-shaped key in the output, wherever it sits in the text', () => {
    fc.assert(
      fc.property(fc.string(), alnum(24, 40), fc.string(), (before, body, after) => {
        const key = `sk-${body}`;
        const out = redactSecretText(`${before} ${key} ${after}`, {} as NodeJS.ProcessEnv);
        expect(out).not.toContain(key);
      }),
      { numRuns: 300 },
    );
  });

  it('is idempotent', () => {
    fc.assert(
      fc.property(fc.string(), alnum(24, 40), (text, body) => {
        const once = redactSecretText(`${text} sk-${body}`, {} as NodeJS.ProcessEnv);
        expect(redactSecretText(once, {} as NodeJS.ProcessEnv)).toBe(once);
      }),
      { numRuns: 200 },
    );
  });

  it('redacts the literal value of any credential variable in the environment it is given', () => {
    fc.assert(
      fc.property(alnum(12, 40), alnum(1, 8), fc.string(), (value, suffix, noise) => {
        // A different env object each run, often with the same number of entries: the cache must not go stale.
        const env = { [`SERVICE_${suffix}_API_KEY`]: value } as NodeJS.ProcessEnv;
        const out = redactSecretText(`${noise}${value}${noise}`, env);
        expect(out).not.toContain(value);
      }),
      { numRuns: 300 },
    );
  });
});

describe('checkOutboundModelUrl (property)', () => {
  const octet = fc.integer({ min: 0, max: 255 });

  it('refuses every link-local IPv4 address, plain or IPv4-mapped IPv6', () => {
    fc.assert(
      fc.property(octet, octet, (c, d) => {
        expect(checkOutboundModelUrl(`http://169.254.${c}.${d}/x`).ok).toBe(false);
        expect(checkOutboundModelUrl(`http://[::ffff:169.254.${c}.${d}]/x`).ok).toBe(false);
      }),
      { numRuns: 200 },
    );
  });

  it('refuses every scheme except http and https, and any URL with embedded credentials', () => {
    fc.assert(
      fc.property(fc.constantFrom('file', 'ftp', 'javascript', 'data', 'gopher', 'ws', 'chrome'), alnum(1, 10), (scheme, rest) => {
        expect(checkOutboundModelUrl(`${scheme}://${rest}/x`).ok).toBe(false);
      }),
    );
    fc.assert(
      fc.property(alnum(1, 8), alnum(1, 8), (user, pass) => {
        expect(checkOutboundModelUrl(`https://${user}:${pass}@example.com/`).ok).toBe(false);
      }),
    );
  });

  it('accepts ordinary public hostnames', () => {
    fc.assert(
      fc.property(alnum(1, 12), fc.constantFrom('com', 'org', 'net', 'io'), (label, tld) => {
        expect(checkOutboundModelUrl(`https://${label.toLowerCase()}.${tld}/v1`).ok).toBe(true);
      }),
    );
  });
});

describe('resolveWorkspacePath (property)', () => {
  let base: string;
  let root: string;
  beforeAll(async () => {
    base = await mkdtemp(path.join(os.tmpdir(), 'ws-prop-'));
    root = path.join(base, 'project');
    await mkdir(path.join(root, 'src'), { recursive: true });
    await mkdir(path.join(base, 'outside'), { recursive: true });
    await symlink(path.join(base, 'outside'), path.join(root, 'link-out'));
  });
  afterAll(async () => {
    await rm(base, { recursive: true, force: true });
  });

  const segment = fc.oneof(fc.constantFrom('..', '.', 'src', 'link-out', '', '%2e%2e', '....'), alnum(1, 6));

  it('never resolves to a location outside the project root', async () => {
    const realRoot = path.join(await import('node:fs/promises').then((fs) => fs.realpath(root)));
    await fc.assert(
      fc.asyncProperty(fc.array(segment, { minLength: 1, maxLength: 6 }), fc.boolean(), async (segments, allowMissing) => {
        const resolved = await resolveWorkspacePath(root, segments.join('/'), { allowMissing });
        if (resolved !== null) {
          expect(resolved === realRoot || resolved.startsWith(`${realRoot}${path.sep}`)).toBe(true);
        }
      }),
      { numRuns: 400 },
    );
  });
});
