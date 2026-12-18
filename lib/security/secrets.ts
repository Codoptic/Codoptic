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
  return SECRET_NAME.test(name);
}

/** Copy of `base` without credential variables, plus `extra` (which is trusted as given). */
export function scrubbedChildEnv(
  base: NodeJS.ProcessEnv = process.env,
  extra: Record<string, string | undefined> = {},
): NodeJS.ProcessEnv {
  const out = {} as NodeJS.ProcessEnv;
  for (const [name, value] of Object.entries(base)) {
    if (value === undefined || isSecretEnvName(name)) continue;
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
  /\bsk-(?:fr-|ant-|proj-|or-v1-)?[A-Za-z0-9_-]{16,}\b/g,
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
];

const ASSIGNMENT = /\b([A-Za-z0-9_]*(?:api[_-]?key|token|secret|password|passwd|authorization|cookie|private[_-]?key)[A-Za-z0-9_]*)(\s*[=:]\s*)("?)(?!(?:Bearer|Basic)\s)[^\s"',;]+\3/gi;
const BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/g;

let literalCache: { size: number; values: string[] } | null = null;

/** Literal credential values held in process.env (cached until the env changes size). */
function serverSecretValues(env: NodeJS.ProcessEnv = process.env): string[] {
  const size = Object.keys(env).length;
  if (literalCache && literalCache.size === size) return literalCache.values;
  const values = new Set<string>();
  for (const [name, raw] of Object.entries(env)) {
    if (!raw || !isSecretEnvName(name)) continue;
    const value = raw.trim().replace(/^['"`]|['"`]$/g, '');
    if (value.length >= 12) values.add(value);
  }
  // Longest first so a key that contains another key is replaced whole.
  literalCache = { size, values: [...values].sort((a, b) => b.length - a.length) };
  return literalCache.values;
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
  return out;
}

/** Test hook: forget cached literal values. */
export function resetSecretCache(): void {
  literalCache = null;
}
