import { describe, expect, it, vi } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import type { CodeAgentContext } from '../toolExecutor';

// Ordinary terminal work must prompt no more than it did on main. Each input is replayed through terminal_write, and through
// main's per-line judgement (every line alone, from the run shell's folder), and the prompts and refusals are counted for both.
// Nothing runs: the session store and the write are replaced.
const store = vi.hoisted(() => ({
  sessions: new Map<string, { id: string; rootPath: string; pty: { process?: string }; typed: unknown }>(),
}));

vi.mock('../ptySessionManager', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../ptySessionManager')>();
  const { foldTerminalInput } = await import('../terminalInput');
  return {
    ...actual,
    getPtySession: (id: string) => store.sessions.get(id),
    writePtySession: (id: string, data: string) => {
      const session = store.sessions.get(id);
      if (!session) return false;
      session.typed = foldTerminalInput(session.typed as never, data).state;
      return true;
    },
  };
});

import { decideShellCommand } from '../shell/policy';
import { sandboxEnabled } from '../sandboxRuntime';
import { emptyTypedInput } from '../terminalInput';
import { terminalWrite, unresolvedOverwriteTargets } from '../tools/terminalTools';

const root = process.cwd();
let prompts = 0;
const host = {
  decide: () => ({ permission: 'auto' as const, approvalRequired: false, reason: '' }),
  parkApproval: async () => {
    prompts += 1;
    return { content: 'PARKED', isError: true };
  },
} as never;
const ctx = { root, runId: undefined, autonomy: 'auto_safe_tools', emitRuntime: async () => {}, emit: () => {}, ledger: new Map(), readFiles: new Set(), artifacts: new Map() } as unknown as CodeAgentContext;

interface Input {
  name: string;
  /** The program in the foreground of the terminal (node-pty's process name). */
  foreground: string;
  writes: string[];
}

// Ordinary work from real sessions: shell commands, REPLs, editors, pagers, prompts, menus, heredocs and Ctrl-C.
const INPUTS: Input[] = [
  { name: 'cd into a folder', foreground: 'zsh', writes: ['cd lib\n'] },
  { name: 'ls', foreground: 'zsh', writes: ['ls -la\n'] },
  { name: 'cd up and test', foreground: 'zsh', writes: ['cd .. && npm test\n'] },
  { name: 'npm run build', foreground: 'zsh', writes: ['npm run build\n'] },
  { name: 'git status', foreground: 'zsh', writes: ['git status\n'] },
  { name: 'git diff one file', foreground: 'zsh', writes: ['git diff src/app.ts\n'] },
  { name: 'git add and commit', foreground: 'zsh', writes: ['git add src/app.ts && git commit -m "fix"\n'] },
  { name: 'pytest one file', foreground: 'zsh', writes: ['pytest -q tests/test_api.py\n'] },
  { name: 'python script', foreground: 'zsh', writes: ['python3 scripts/check.py\n'] },
  { name: 'node script', foreground: 'zsh', writes: ['node scripts/build.js\n'] },
  { name: 'cat a file', foreground: 'zsh', writes: ['cat README.md\n'] },
  { name: 'grep the tree', foreground: 'zsh', writes: ['grep -rn "TODO" src\n'] },
  { name: 'cd then read', foreground: 'zsh', writes: ['cd lib\n', 'cat index.ts\n'] },
  { name: 'cd then list and read up', foreground: 'zsh', writes: ['cd lib\n', 'ls\n', 'cat ../README.md\n'] },
  { name: 'cd then run vitest on a file', foreground: 'zsh', writes: ['cd lib\n', 'npx vitest run foo.test.ts\n'] },
  { name: 'cd back with cd -', foreground: 'zsh', writes: ['cd lib\n', 'cd -\n', 'ls\n'] },
  { name: 'heredoc to a project file', foreground: 'zsh', writes: ['cat > notes.txt <<\'EOF\'\n', 'hello\n', 'EOF\n'] },
  { name: 'redirect to a project file', foreground: 'zsh', writes: ['echo hi > out.txt\n'] },
  { name: 'mkdir, cd, ls', foreground: 'zsh', writes: ['mkdir -p build && cd build && ls\n'] },
  { name: 'export a variable', foreground: 'zsh', writes: ['export NODE_ENV=test\n'] },
  { name: 'Ctrl-C at the prompt', foreground: 'zsh', writes: ['\x03'] },
  { name: 'shell started through sudo', foreground: 'sudo', writes: ['ls\n'] },
  { name: 'shell reached over ssh', foreground: 'ssh', writes: ['cd project\n', 'npm test\n'] },
  { name: 'python REPL lines', foreground: 'python3', writes: ['x = 1\n', 'print(x)\n', 'import os\n', "os.listdir('.')\n"] },
  { name: 'python REPL history recall', foreground: 'python3', writes: ['\x1b[A\r'] },
  { name: 'python REPL Ctrl-D', foreground: 'python3', writes: ['\x04'] },
  { name: 'node REPL lines', foreground: 'node', writes: ['const a = 2\n', 'a + 1\n'] },
  { name: 'ipython lines', foreground: 'ipython', writes: ['df = 1\n'] },
  { name: 'vim insert and save', foreground: 'vim', writes: ['i', 'hello world', '\x1b', ':wq\r'] },
  { name: 'vim navigation', foreground: 'vim', writes: ['jjdd', '\x1b', ':w\r'] },
  { name: 'vim Ctrl-C', foreground: 'vim', writes: ['\x03'] },
  { name: 'git commit message in vim', foreground: 'vim', writes: ['fix the parser\n', '\x1b', ':wq\r'] },
  { name: 'pager search', foreground: 'less', writes: ['/error\r', 'q'] },
  { name: 'y/n answer', foreground: 'npm', writes: ['y\n'] },
  { name: 'git log', foreground: 'zsh', writes: ['git log --oneline -5\n'] },
  { name: 'make a target', foreground: 'zsh', writes: ['make test\n'] },
  { name: 'cd into src and lint', foreground: 'zsh', writes: ['cd src\n', 'npm run lint\n'] },
  { name: 'pytest then cd back', foreground: 'zsh', writes: ['pytest -q\n', 'cd ..\n'] },
  { name: 'installer menu arrows', foreground: 'npm', writes: ['\x1b[B', '\x1b[B', '\r'] },
  { name: 'npm init answers', foreground: 'node', writes: ['my-package\r', '1.0.0\r'] },
];

/** Main's judgement of one write: each line alone, from the run shell's folder. Returns what it stops, if anything. */
function mainStops(data: string): { prompts: number; refusals: number } {
  for (const line of data.split(/\r\n|\r|\n/).map((item) => item.trim()).filter(Boolean)) {
    const judged = decideShellCommand(line, { root, cwd: root, sandboxActive: sandboxEnabled() });
    if (judged.verdict === 'deny') return { prompts: 0, refusals: 1 };
    if (unresolvedOverwriteTargets(line, root).length || judged.verdict === 'ask') return { prompts: 1, refusals: 0 };
  }
  return { prompts: 0, refusals: 0 };
}

/** The current terminal_write over the same writes: prompts and refusals, counted the same way. */
async function currentStops(input: Input): Promise<{ prompts: number; refusals: number }> {
  store.sessions.set('ordinary', { id: 'ordinary', rootPath: root, pty: { process: input.foreground }, typed: emptyTypedInput() });
  prompts = 0;
  let refusals = 0;
  for (const data of input.writes) {
    const result = await terminalWrite(host, { id: 'o', name: 'terminal_write', input: { sessionId: 'ordinary', data } } as ToolCall, ctx);
    if (result.refused) refusals += 1;
    if (result.content === 'PARKED' || result.refused) break;
  }
  return { prompts, refusals };
}

describe('ordinary terminal work prompts no more than on main', () => {
  it('counts the prompts for about forty ordinary inputs, before and after', async () => {
    expect(INPUTS.length).toBeGreaterThanOrEqual(40);
    let mainTotal = 0;
    let currentTotal = 0;
    const rows: string[] = [];
    const worse: string[] = [];
    for (const input of INPUTS) {
      const main = input.writes.reduce(
        (sum, data) => {
          const stop = mainStops(data);
          return { prompts: sum.prompts + stop.prompts, refusals: sum.refusals + stop.refusals };
        },
        { prompts: 0, refusals: 0 },
      );
      const current = await currentStops(input);
      mainTotal += main.prompts;
      currentTotal += current.prompts;
      rows.push(`${input.name}: main ${main.prompts}/${main.refusals} now ${current.prompts}/${current.refusals}`);
      if (current.prompts > main.prompts || current.refusals > main.refusals) worse.push(input.name);
    }
    console.log(`ORDINARY INPUTS (${INPUTS.length})\n${rows.join('\n')}\nprompts: main ${mainTotal}, now ${currentTotal}`);
    expect(worse).toEqual([]);
  });
});
