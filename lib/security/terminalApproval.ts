/**
 * "Approve from the terminal and editors" (V4 point 1).
 *
 * The API token alone can decline a tool call but never approve one. Approving from a terminal or an editor needs a second
 * secret that the person switches on once in Settings. While it is on, this file holds a random 32-byte secret in the
 * Codoptic state folder (mode 0600, its own file). The command line and `codoptic acp` send it in their own header, and the
 * server accepts it for tool-calls/<id>/approve and nothing else. Turning the switch off deletes the file at once.
 *
 * The secret is never logged, never put in an event, an answer or an error, and compared in constant time. The agent's shell
 * cannot read the file: the sandbox profile denies reading it (sandboxRuntime.ts). With the sandbox off a command can read it,
 * which the Settings line says in plain words.
 */
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { safeEqual } from './apiToken';

export const TERMINAL_APPROVAL_HEADER = 'x-codoptic-approval';
export const TERMINAL_APPROVAL_FILE = 'terminal-approval.key';

/** The only route the terminal secret may approve. Any other route refuses it, whatever it presents. */
export const TERMINAL_APPROVAL_ROUTE = /^\/api\/code-space\/tool-calls\/[^/]+\/approve$/;

export function terminalApprovalFile(env: Record<string, string | undefined> = process.env): string {
  return path.join(env.CODOPTIC_STATE_DIR || path.join(os.homedir(), '.codoptic'), TERMINAL_APPROVAL_FILE);
}

export function terminalApprovalOn(file = terminalApprovalFile()): boolean {
  return existsSync(file);
}

/** Reads the secret, or '' when the switch is off or the file cannot be read. Its text is never shown to anyone. */
export function readTerminalApprovalSecret(file = terminalApprovalFile()): string {
  try {
    return readFileSync(file, 'utf8').trim();
  } catch {
    return '';
  }
}

/** Turns the switch on: a new secret each time. Returns nothing, so the secret never leaves this module. */
export function enableTerminalApproval(file = terminalApprovalFile()): void {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const secret = randomBytes(32).toString('base64url');
  writeFileSync(file, `${secret}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
}

/** Turns the switch off: the file is deleted. Nothing is left that could approve. */
export function disableTerminalApproval(file = terminalApprovalFile()): void {
  rmSync(file, { force: true });
}

/** True only when the route is a tool-call approval, the header is present and it matches the stored secret. */
export function terminalApprovalAllows(pathname: string, presented: string | null | undefined, file = terminalApprovalFile()): boolean {
  if (!TERMINAL_APPROVAL_ROUTE.test(pathname)) return false;
  const value = presented?.trim() ?? '';
  if (!value) return false;
  const expected = readTerminalApprovalSecret(file);
  return expected.length > 0 && safeEqual(value, expected);
}
