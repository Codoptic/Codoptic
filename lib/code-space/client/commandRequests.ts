import { fetchWithTimeout, type FetchWithTimeoutInit } from './fetchWithTimeout';

type Fetcher = (input: RequestInfo | URL, init?: FetchWithTimeoutInit) => Promise<Response>;

/** One entry of the slash-command picker. Names and hints only: the server never sends the prompt text. */
export interface SlashCommand {
  name: string;
  description: string;
  argumentHint?: string;
  /** `app` is a command of the app itself (appCommands.ts); the server never sends one. */
  origin: 'app' | 'project' | 'user' | 'skill' | 'mcp' | 'workflow';
  /** Other names it answers to. */
  aliases?: string[];
}

export type FetchCommandsOutcome =
  | { ok: true; commands: SlashCommand[]; projectTrusted: boolean }
  | { ok: false; error: string };

/** The custom commands a project offers. Resolves ok=false (never throws) so the composer simply shows no picker. */
export async function fetchCommands(rootPath: string, fetcher: Fetcher = fetchWithTimeout): Promise<FetchCommandsOutcome> {
  try {
    const response = await fetcher('/api/code-space/commands', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rootPath }),
    });
    const payload = (await response.json().catch(() => null)) as {
      commands?: unknown;
      projectTrusted?: unknown;
      error?: unknown;
    } | null;
    if (!response.ok) {
      const message = typeof payload?.error === 'string' && payload.error.trim() ? payload.error : `Could not load the commands (HTTP ${response.status}).`;
      return { ok: false, error: message };
    }
    if (!payload || !Array.isArray(payload.commands)) return { ok: false, error: 'The server sent an unexpected command list.' };
    return { ok: true, commands: payload.commands as SlashCommand[], projectTrusted: payload.projectTrusted === true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
