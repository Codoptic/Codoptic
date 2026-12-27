import { mkdir, mkdtemp, rm, writeFile, chmod } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { compileToolMatcher, HOOK_TIMEOUT_MAX_MS, matcherCovers, parseHookOutput, parseHooksFile, loadUserHooks, runPreToolUseHooks, unrunHookEvents } from '../userHooks';
import { grantHookTrust } from '../workspaceTrust';

// M11: Claude's nested hook shape, regular-expression matchers, per-hook timeouts, permissionDecision, additionalContext.
// Deny wins; allow never overrides Codoptic's own refusals (an allow simply changes nothing here).

let repo: string;
let stateDir: string;
let saved: string | undefined;
const payload = { runId: 'r1', tool: 'write_file', toolInput: { path: 'a.txt' } };

beforeEach(async () => {
  repo = await mkdtemp(path.join(process.cwd(), '.tmp-hooks-claude-'));
  stateDir = await mkdtemp(path.join(process.cwd(), '.tmp-hooks-claude-state-'));
  saved = process.env.CODOPTIC_TRUST_FILE;
  process.env.CODOPTIC_TRUST_FILE = path.join(stateDir, 'trust.json');
  await mkdir(path.join(repo, '.agent'), { recursive: true });
});

afterEach(async () => {
  if (saved === undefined) delete process.env.CODOPTIC_TRUST_FILE;
  else process.env.CODOPTIC_TRUST_FILE = saved;
  await rm(repo, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
});

async function trustedWith(config: unknown) {
  await writeFile(path.join(repo, '.agent', 'hooks.json'), JSON.stringify(config), 'utf8');
  const loaded = await loadUserHooks(repo);
  await grantHookTrust(repo, loaded.pinned!.digest);
  return loadUserHooks(repo);
}

describe('hook file formats', () => {
  it('reads the nested shape and the flat shape to the same entries', () => {
    const nested = parseHooksFile(JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'write_file', hooks: [{ type: 'command', command: './g.sh' }] }] } }));
    const flat = parseHooksFile(JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'write_file', command: './g.sh' }] } }));
    expect(nested.problem).toBeUndefined();
    expect(nested.hooks).toEqual(flat.hooks);
  });

  it('refuses a hook type it cannot run, naming it', () => {
    const parsed = parseHooksFile(JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: 'prompt', prompt: 'x' }] }] } }));
    expect(parsed.problem).toMatch(/"prompt" hook/);
  });

  it('turns a timeout in seconds into milliseconds and refuses one over 600 s', () => {
    const ok = parseHooksFile(JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ command: './g.sh', timeout: 90 }] }] } }));
    expect(ok.hooks?.PreToolUse?.[0]?.timeoutMs).toBe(90_000);
    expect(HOOK_TIMEOUT_MAX_MS).toBe(600_000);
    expect(parseHooksFile(JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ command: 'x', timeout: 601 }] }] } })).problem).toMatch(/timeout/);
    expect(parseHooksFile(JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ command: 'x', timeout: -1 }] }] } })).problem).toMatch(/timeout/);
  });

  it('accepts a regular-expression matcher, and refuses one that does not compile or is too long', () => {
    expect(parseHooksFile(JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'mcp__.*', command: 'x' }] } })).problem).toBeUndefined();
    expect(parseHooksFile(JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'mcp__(', command: 'x' }] } })).problem).toMatch(/matcher/);
    expect(parseHooksFile(JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'a'.repeat(201), command: 'x' }] } })).problem).toMatch(/matcher/);
  });

  it('refuses a nested-quantifier matcher that could take exponential time', () => {
    expect(compileToolMatcher('(a+)+$')).toBeNull();
    expect(parseHooksFile(JSON.stringify({ hooks: { PreToolUse: [{ matcher: '(a+)+$', command: 'x' }] } })).problem).toMatch(/matcher/);
  });

  it('matches whole tool names for regular expressions and plain lists alike', () => {
    expect(matcherCovers('write_file|edit_file', 'edit_file')).toBe(true);
    expect(matcherCovers('write_file', 'write_file_now')).toBe(false);
    expect(matcherCovers('mcp__.*', 'mcp__docs__find')).toBe(true);
    expect(matcherCovers('mcp__.*', 'run_command')).toBe(false);
    expect(matcherCovers(undefined, 'anything')).toBe(true);
  });

  it('reports the Claude events it does not fire as not run, and accepts them without refusing the file', () => {
    const parsed = parseHooksFile(JSON.stringify({ hooks: { Notification: [{ hooks: [{ command: 'notify.sh' }] }] } }));
    expect(parsed.problem).toBeUndefined();
    expect(unrunHookEvents({ hooks: parsed.hooks })).toEqual(['Notification']);
  });
});

describe('hook output', () => {
  it('reads permissionDecision, reason and additionalContext from Claude output', () => {
    const out = parseHookOutput(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'no writes' } }));
    expect(out).toEqual({ permissionDecision: 'deny', reason: 'no writes' });
    expect(parseHookOutput(JSON.stringify({ hookSpecificOutput: { permissionDecision: 'maybe' } })).permissionDecision).toBeUndefined();
    expect(parseHookOutput('plain text')).toEqual({});
  });
});

describe('PreToolUse decisions', () => {
  it('a deny from Claude-format output blocks the call with its reason', async () => {
    const config = await trustedWith({
      hooks: { PreToolUse: [{ matcher: 'write_file', hooks: [{ type: 'command', command: `printf '%s' '{"hookSpecificOutput":{"permissionDecision":"deny","permissionDecisionReason":"read only today"}}'` }] }] },
    });
    const decision = await runPreToolUseHooks(config, { ...payload, root: repo });
    expect(decision.block).toBe(true);
    expect(decision.reason).toContain('read only today');
  });

  it('an allow does not stop a later hook that denies, so deny wins', async () => {
    const config = await trustedWith({
      hooks: {
        PreToolUse: [
          { hooks: [{ command: `printf '%s' '{"hookSpecificOutput":{"permissionDecision":"allow"}}'` }] },
          { hooks: [{ command: 'exit 2' }] },
        ],
      },
    });
    const decision = await runPreToolUseHooks(config, { ...payload, root: repo });
    expect(decision.block).toBe(true);
  });

  it('a hook with a 90 s timeout is not killed at 10 s (the per-hook timeout is used)', async () => {
    const config = await trustedWith({ hooks: { PreToolUse: [{ hooks: [{ command: 'sleep 0.2; echo ok', timeout: 90 }] }] } });
    const entry = config.hooks?.PreToolUse?.[0];
    expect(entry?.timeoutMs).toBe(90_000);
    const decision = await runPreToolUseHooks(config, { ...payload, root: repo });
    expect(decision.block).toBe(false);
  });

  it('the same guard in both formats gives the same decision', async () => {
    const script = path.join(repo, 'guard.sh');
    await writeFile(script, '#!/bin/sh\nexit 2\n');
    await chmod(script, 0o755);
    const nested = await trustedWith({ hooks: { PreToolUse: [{ matcher: 'write_file', hooks: [{ type: 'command', command: './guard.sh' }] }] } });
    const nestedDecision = await runPreToolUseHooks(nested, { ...payload, root: repo });
    await rm(path.join(repo, '.agent', 'hooks.json'));
    const flat = await trustedWith({ hooks: { PreToolUse: [{ matcher: 'write_file', command: './guard.sh' }] } });
    const flatDecision = await runPreToolUseHooks(flat, { ...payload, root: repo });
    expect(nestedDecision.block).toBe(true);
    expect(flatDecision.block).toBe(nestedDecision.block);
  });

  it('additionalContext from a PreToolUse hook is returned for the model and does not block', async () => {
    const config = await trustedWith({
      hooks: { PreToolUse: [{ hooks: [{ command: `printf '%s' '{"hookSpecificOutput":{"additionalContext":"Use the staging API."}}'` }] }] },
    });
    const decision = await runPreToolUseHooks(config, { ...payload, root: repo });
    expect(decision.block).toBe(false);
    expect(decision.context).toBe('Use the staging API.');
  });
});
