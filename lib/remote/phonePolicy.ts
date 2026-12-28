import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CODE_SPACE_EXECUTION_POLICIES, type CodeSpaceExecutionPolicy } from '@/lib/code-space/executionPolicy';

/**
 * How a run started from the phone treats edits. Desktop keeps this in the page; the phone has no page of its own on the Mac,
 * so the choice is stored here. The default stays auto, which is what phone starts already used.
 */
const DEFAULT: CodeSpaceExecutionPolicy = 'auto';

const file = () => path.join(process.env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic'), 'phone-policy.json');

export function phonePolicy(): CodeSpaceExecutionPolicy {
  try {
    const value = JSON.parse(readFileSync(file(), 'utf8')) as { policy?: unknown };
    return CODE_SPACE_EXECUTION_POLICIES.includes(value.policy as CodeSpaceExecutionPolicy) ? (value.policy as CodeSpaceExecutionPolicy) : DEFAULT;
  } catch {
    return DEFAULT;
  }
}

export function setPhonePolicy(policy: CodeSpaceExecutionPolicy): CodeSpaceExecutionPolicy {
  const next = CODE_SPACE_EXECUTION_POLICIES.includes(policy) ? policy : DEFAULT;
  mkdirSync(path.dirname(file()), { recursive: true, mode: 0o700 });
  writeFileSync(file(), JSON.stringify({ policy: next }), { mode: 0o600 });
  return next;
}

/** Review each change proposes edits. Safe keeps them, and still asks before risky steps. */
export const phoneAutonomy = (): 'suggest_only' | 'auto_safe_tools' => (phonePolicy() === 'manual' ? 'suggest_only' : 'auto_safe_tools');
