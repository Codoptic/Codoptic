import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { McpError } from './errors';

/**
 * Secrets in the macOS Keychain, through /usr/bin/security. The secret is never in an argument list (argv is visible to other
 * programs on the machine): a write sends the whole command on standard input to `security -i`, and a read takes the value from
 * `security`'s standard output. Every write is read back before the caller treats it as stored.
 */

export const KEYCHAIN_SERVICE = 'Codoptic MCP sign-in';
const SECURITY = '/usr/bin/security';
const NOT_FOUND = 44;
const RUN_TIMEOUT_MS = 15_000;

export interface SecurityResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs `security` with the given arguments and optional standard input. The tests pass a fake; production uses the real binary. */
export type SecurityRunner = (args: string[], stdin?: string) => Promise<SecurityResult>;

export const runSecurity: SecurityRunner = (args, stdin) =>
  new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (result: SecurityResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const child = spawn(SECURITY, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish({ code: null, stdout, stderr: 'timed out' });
    }, RUN_TIMEOUT_MS);
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    child.on('error', (error) => finish({ code: null, stdout, stderr: error.message }));
    child.on('close', (code) => finish({ code, stdout, stderr }));
    child.stdin.on('error', () => undefined);
    child.stdin.end(stdin ?? '');
  });

/** Quoting for `security -i`: a double-quoted word, with backslash and double quote escaped. Line breaks cannot be stored. */
function quoteWord(value: string): string {
  if (/[\r\n\0]/.test(value)) throw new McpError('mcp_keychain_invalid', 'a secret with a line break cannot be stored in the Keychain');
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

export class SecretKeychain {
  constructor(private readonly run: SecurityRunner = runSecurity) {}

  /** True on macOS when the security tool is installed. Elsewhere the caller keeps its file. */
  static available(): boolean {
    return process.platform === 'darwin' && existsSync(SECURITY);
  }

  /** The stored value for an account, or null when there is none. Any other failure is thrown and names no value. */
  async get(account: string): Promise<string | null> {
    const result = await this.run(['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', account, '-w']);
    if (result.code === NOT_FOUND) return null;
    if (result.code !== 0) throw new McpError('mcp_keychain_failed', 'the Keychain did not give the stored sign-in; unlock it and try again');
    return result.stdout.replace(/\r?\n$/, '');
  }

  /** Stores the value and reads it back. Throws unless the read-back matches exactly. */
  async set(account: string, secret: string): Promise<void> {
    if (!secret) throw new McpError('mcp_keychain_invalid', 'nothing to store');
    const line = `add-generic-password -U -s ${quoteWord(KEYCHAIN_SERVICE)} -a ${quoteWord(account)} -w ${quoteWord(secret)}\n`;
    const result = await this.run(['-i'], line);
    if (result.code !== 0) throw new McpError('mcp_keychain_failed', 'the Keychain did not store the sign-in; unlock it and try again');
    if ((await this.get(account)) !== secret) throw new McpError('mcp_keychain_failed', 'the Keychain did not return the stored sign-in as written');
  }

  /** Removes the value. An account that is already gone is not an error. */
  async remove(account: string): Promise<void> {
    const result = await this.run(['delete-generic-password', '-s', KEYCHAIN_SERVICE, '-a', account]);
    if (result.code !== 0 && result.code !== NOT_FOUND) throw new McpError('mcp_keychain_failed', 'the Keychain did not remove the sign-in');
  }
}
