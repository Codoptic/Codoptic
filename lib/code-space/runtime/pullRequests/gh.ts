import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';
import { redactSecretText, scrubbedChildEnv } from '@/lib/security/secrets';

const run = promisify(execFile);

export type GhResult =
  | { ok: true; stdout: string }
  | { ok: false; kind: 'missing' | 'signed_out' | 'failed'; message: string };

/**
 * Runs the GitHub CLI with a fixed argument list (never a shell line), without prompts. A missing program and a signed-out
 * CLI are told apart, because the watcher stops on both and says why once.
 */
export async function gh(args: string[], cwd: string, timeoutMs = 60_000): Promise<GhResult> {
  // A missing folder makes node report ENOENT too, which would read as a missing program: say what is missing.
  if (!existsSync(cwd)) return { ok: false, kind: 'failed', message: `The folder gh runs in is gone: ${cwd}` };
  try {
    const { stdout } = await run('gh', args, {
      cwd,
      env: scrubbedChildEnv(process.env, { GH_PROMPT_DISABLED: '1', NO_COLOR: '1' }),
      timeout: timeoutMs,
      maxBuffer: 32 * 1024 * 1024,
    });
    return { ok: true, stdout };
  } catch (error) {
    const failure = error as { code?: string | number; stderr?: string; message?: string };
    if (failure.code === 'ENOENT') return { ok: false, kind: 'missing', message: 'The GitHub CLI (gh) is not installed on this Mac.' };
    const text = redactSecretText(String(failure.stderr || failure.message || 'gh failed'));
    // This one also ends with "use gh auth login", though signing in would not help.
    if (/none of the git remotes/i.test(text)) return { ok: false, kind: 'failed', message: 'This project’s remote is not on GitHub.' };
    // gh ends with 4 when it needs a sign-in.
    if (Number(failure.code) === 4 || /not logged in|gh auth login|authentication required|no oauth token/i.test(text)) {
      return { ok: false, kind: 'signed_out', message: 'The GitHub CLI (gh) is not signed in. Run gh auth login.' };
    }
    return { ok: false, kind: 'failed', message: text.split('\n').find((line) => line.trim())?.slice(0, 300) ?? 'gh failed' };
  }
}
