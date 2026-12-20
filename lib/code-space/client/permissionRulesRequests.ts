import { fetchWithTimeout, type FetchWithTimeoutInit } from './fetchWithTimeout';

export type RuleEffect = 'allow' | 'ask' | 'deny';

export interface PermissionRuleSet {
  allow: string[];
  ask: string[];
  deny: string[];
}

export type PermissionRulesOutcome = { ok: true; rules: PermissionRuleSet } | { ok: false; error: string };

type Fetcher = (input: RequestInfo | URL, init?: FetchWithTimeoutInit) => Promise<Response>;

const TIMEOUT_MS = 10_000;

// The browser names the project's folder: its own project ids are not server records. See app/api/code-space/permission-rules.
const RULES_URL = '/api/code-space/permission-rules';

async function describeFailure(response: Response, fallback: string): Promise<string> {
  try {
    const payload = (await response.clone().json()) as { error?: unknown };
    if (typeof payload.error === 'string' && payload.error.trim()) return payload.error;
  } catch {
    // Not JSON; fall through.
  }
  return `${fallback} (HTTP ${response.status}).`;
}

function readRules(payload: unknown): PermissionRuleSet | null {
  const rules = (payload as { rules?: Partial<Record<RuleEffect, unknown>> } | null)?.rules;
  if (!rules) return null;
  const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);
  return { allow: list(rules.allow), ask: list(rules.ask), deny: list(rules.deny) };
}

async function send(
  fetcher: Fetcher,
  rootPath: string,
  init: FetchWithTimeoutInit,
  fallback: string,
): Promise<PermissionRulesOutcome> {
  const url = init.method === 'GET' ? `${RULES_URL}?rootPath=${encodeURIComponent(rootPath)}` : RULES_URL;
  try {
    const response = await fetcher(url, { timeoutMs: TIMEOUT_MS, ...init });
    if (!response.ok) return { ok: false, error: await describeFailure(response, fallback) };
    const rules = readRules(await response.json());
    if (!rules) return { ok: false, error: `${fallback}: the server sent no rules.` };
    return { ok: true, rules };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** The permission rules of the project in a folder. Resolves ok=false (never throws) so the panel can show the error. */
export function fetchRules(rootPath: string, fetcher: Fetcher = fetchWithTimeout): Promise<PermissionRulesOutcome> {
  return send(fetcher, rootPath, { method: 'GET' }, 'Could not load the permission rules');
}

/** Add one rule to one list. */
export function addRule(rootPath: string, effect: RuleEffect, rule: string, fetcher: Fetcher = fetchWithTimeout): Promise<PermissionRulesOutcome> {
  return send(
    fetcher,
    rootPath,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rootPath, effect, rule }) },
    'The rule could not be added',
  );
}

/** Remove one rule from one list. */
export function removeRule(rootPath: string, effect: RuleEffect, rule: string, fetcher: Fetcher = fetchWithTimeout): Promise<PermissionRulesOutcome> {
  return send(
    fetcher,
    rootPath,
    { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rootPath, effect, rule }) },
    'The rule could not be removed',
  );
}
