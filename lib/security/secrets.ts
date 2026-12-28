/**
 * Secret hygiene shared by everything that spawns a process or shows its output.
 *
 * Root Cause vs Logic: Next loads .env.local into process.env, so every terminal command and
 * PTY the agent opened inherited ~100 provider keys; `env` or `printenv` printed them, and the
 * output redactor only knew `sk-`, `ghp_` and `xox*` shapes. Child processes now get an env
 * without credential variables, and output is scrubbed of both known key shapes and the literal
 * values of every credential the server holds.
 */

const SECRET_NAME = /((?:^|_)KEYS?(?:_|$)|API[_-]?KEY|SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE[_-]?KEY|CREDENTIAL|ACCESS[_-]?KEY|AUTH|COOKIE|SESSION|MONGO|DATABASE_URL|DSN|SMTP|IMAP|WEBHOOK)/i;

/** Names a child process genuinely needs even though they match the secret pattern. */
const ALLOW_NAMES = new Set(['SSH_AUTH_SOCK', 'GPG_TTY']);

export function isSecretEnvName(name: string): boolean {
  if (ALLOW_NAMES.has(name)) return false;
  // Git reads these as a numbered list. Dropping KEY_n because the name contains KEY leaves COUNT set and every git call fails.
  if (/^GIT_CONFIG_(?:COUNT|KEY_\d+|VALUE_\d+)$/.test(name)) return false;
  return SECRET_NAME.test(name);
}

/**
 * Codoptic's own process settings, which would change how the edited project behaves. `next start` sets NODE_ENV to
 * production, so an agent's `npm install` left out devDependencies (re-bench sysC1: the project's build removed vite and
 * then failed, and the run spent its repair on a failure it had not caused). npm describes Codoptic's own package in
 * npm_package_* and npm_lifecycle_* when Codoptic was started through `npm start`. PORT is the one Codoptic listens on: a
 * project's `npm run dev` took it and died with EADDRINUSE (live probe P26).
 */
const HOST_ONLY_NAME = /^(?:NODE_ENV|PORT|NEXT_RUNTIME|NEXT_PHASE|__NEXT_.*|NEXT_PRIVATE_.*|npm_package_.*|npm_lifecycle_.*)$/;

/** Copy of `base` without credential variables or Codoptic's own process settings, plus `extra` (trusted as given). */
export function scrubbedChildEnv(
  base: NodeJS.ProcessEnv = process.env,
  extra: Record<string, string | undefined> = {},
): NodeJS.ProcessEnv {
  const out = {} as NodeJS.ProcessEnv;
  for (const [name, value] of Object.entries(base)) {
    if (value === undefined || isSecretEnvName(name) || HOST_ONLY_NAME.test(name)) continue;
    // Scrub by value too: a credential under an innocuous name (FR_POOL_1, NIM_1) is still a credential.
    if (KEY_SHAPES.some((shape) => new RegExp(shape.source).test(value))) continue;
    out[name] = value;
  }
  for (const [name, value] of Object.entries(extra)) {
    if (value !== undefined) out[name] = value;
  }
  return out;
}

const KEY_SHAPES: RegExp[] = [
  /\bsk-(?:fr-|ant-|proj-|or-v1-)?[A-Za-z0-9_-]{12,}\b/g,
  /\bnvapi-[A-Za-z0-9_-]{20,}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}\b/g,
  /\bgsk_[A-Za-z0-9]{20,}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bglpat-[A-Za-z0-9_-]{20,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
  /\bnpm_[A-Za-z0-9]{30,}\b/g,
  /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/g,
  /\bya29\.[0-9A-Za-z_-]{20,}\b/g,
  // A password in a URL, such as postgres://user:pass@host. The scheme and user go with it; the host stays readable.
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/'"`]+:[^\s@/'"`]+@/gi,
];

const ASSIGNMENT = /\b([A-Za-z0-9]+_pass|[A-Za-z0-9_]*(?:api[_-]?key|token|secret|password|passwd|authorization|cookie|private[_-]?key)[A-Za-z0-9_]*)(\s*[=:]\s*)("?)(?!(?:Bearer|Basic)\s)[^\s"',;`*]+\3/gi;
/** The same in JSON, `"password": "..."`. A version such as "^1.2.3" under a package named like a secret is left alone. */
const JSON_ASSIGNMENT = /("(?:[A-Za-z0-9_-]*(?:api[_-]?key|token|secret|password|passwd|private[_-]?key)|pass)"\s*:\s*")(?![~^<>=*]*\d+(?:\.|"))(?!(?:Bearer|Basic)\s)[^"\n]{6,}(")/gi;
const BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/g;

/**
 * Literal credential values held in the environment, longest first. Recomputed on every call: a cache keyed on
 * the number of variables went stale when a secret changed without the count changing, leaving the new value
 * unredacted. About a hundred variables cost microseconds.
 */
function serverSecretValues(env: NodeJS.ProcessEnv = process.env): string[] {
  const values = new Set<string>();
  for (const [name, raw] of Object.entries(env)) {
    if (!raw || !isSecretEnvName(name)) continue;
    const value = raw.trim().replace(/^['"`]|['"`]$/g, '');
    if (value.length >= 12) values.add(value);
  }
  // Longest first so a key that contains another key is replaced whole.
  return [...values].sort((a, b) => b.length - a.length);
}

export function redactSecretText(text: string, env: NodeJS.ProcessEnv = process.env): string {
  if (!text) return text;
  let out = text;
  for (const value of serverSecretValues(env)) {
    if (out.includes(value)) out = out.split(value).join('[REDACTED]');
  }
  for (const shape of KEY_SHAPES) out = out.replace(shape, '[REDACTED]');
  out = out.replace(BEARER, '$1 [REDACTED]');
  out = out.replace(ASSIGNMENT, '$1$2$3[REDACTED]$3');
  out = out.replace(JSON_ASSIGNMENT, '$1[REDACTED]$2');
  return out;
}

/**
 * True when text holds a credential in a form that is known by its shape: a provider key, a token or a private key block.
 * Looser patterns (a line such as `token = getToken()`) are left out, since ordinary code would match them.
 */
export function containsCredential(text: string): boolean {
  if (/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(text)) return true;
  return KEY_SHAPES.some((shape) => text.search(shape) >= 0);
}

const SECRET_FIELD = /(api[_-]?key|token|secret|password|authorization|cookie|private[_-]?key)/i;

/**
 * A copy of `value` that is safe to write to disk: a string is scrubbed in place (so a command that quotes a key keeps
 * its other words), and a field whose name says it holds a secret is replaced whole. Numbers and booleans stay.
 */
export function redactSecretsDeep(value: unknown, env: NodeJS.ProcessEnv = process.env): unknown {
  if (typeof value === 'string') return redactSecretText(value, env);
  if (Array.isArray(value)) return value.map((item) => redactSecretsDeep(item, env));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [
        key,
        SECRET_FIELD.test(key) && (typeof item === 'string' || (item !== null && typeof item === 'object')) ? '[REDACTED]' : redactSecretsDeep(item, env),
      ]),
    );
  }
  return value;
}

/** Kept for existing callers and tests; there is no cache to reset any more. */
export function resetSecretCache(): void {}
