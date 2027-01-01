import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { createDefaultToolRegistry } from '../toolRegistry';
import { leftTheProject, searchesWholeDisk } from '../tools/lostHelper';

const home = os.homedir();

describe('a helper that has lost its project', () => {
  it('searches the whole disk in these lines, and not in those', () => {
    for (const line of ['find / -name "package.json" -path "*demo-t4*" 2>/dev/null; echo done', 'ls; find ~ -name todo.js', `cd x && find ${home} -type f`, 'find -L $HOME -name a', 'find . / -name a', `find "${path.dirname(home)}" -name a`]) expect(searchesWholeDisk(line), line).toBe(true);
    for (const line of ['find . -name "*.js"', 'find src test -type f', `find ${home}/projects/app -name a`, 'find /usr/local/lib/node -name a', 'echo "find / me"', 'grep -rn find /tmp/x', 'find . -path "/" -prune']) expect(searchesWholeDisk(line), line).toBe(false);
  });

  it('left the project only when its cd really went somewhere else', () => {
    const root = process.cwd();
    expect(leftTheProject(`cd ${home} 2>/dev/null; npm test`, root, [root])).toBe(home);
    expect(leftTheProject('cd ~ && npm test', root, [root])).toBe(home);
    for (const line of ['cd /Users/... 2>/dev/null; ls', `cd ${root}/lib && ls`, 'cd lib && ls', `cd "${root}" && npm test`, 'npm test', `echo cd ${home}`]) expect(leftTheProject(line, root, [root]), line).toBeNull();
  });

  it('is told once, may insist, and hears where a command ran; the main agent is not held', async () => {
    const root = await mkdtemp(path.join(process.cwd(), '.tmp-lost-'));
    try {
      const context = (isSubagent: boolean) => ({
        root, runId: 'r', projectId: 'p', sessionId: 's', autonomy: 'full_access_local', isSubagent, emit: () => {}, emitRuntime: async () => {}, ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(),
        editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [], registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(), userRequest: 'x', scratchFiles: new Set(),
      }) as unknown as CodeAgentContext;
      const run = (ctx: CodeAgentContext, command: string) => new ToolExecutor().execute({ id: 'c', name: 'run_command', input: { command } }, ctx);
      const search = 'find / -maxdepth 0 -name nothing-here';
      const helper = context(true);
      expect((await run(helper, search)).content).toContain('Held once, nothing was run');
      expect((await run(helper, search)).content).not.toContain('Held once');
      expect((await run(helper, 'cd / && pwd')).content).toMatch(/^\[This ran in \/, which is not the project/);
      expect((await run(helper, 'pwd')).content).not.toContain('not the project');
      expect((await run(context(false), search)).content).not.toContain('Held once');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 60_000);
});
