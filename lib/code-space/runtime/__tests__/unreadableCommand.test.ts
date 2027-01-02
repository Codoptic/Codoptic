/** A command no shell can read goes back to the agent at once: nobody is asked to approve it, and nothing of it runs. */
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CodeAgentContext } from '../toolExecutor';
import { agentShell, runCommand } from '../tools/terminalTools';
import { unreadableCommand } from '../unreadableCommand';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-unreadable-'));
});
afterEach(() => rm(root, { recursive: true, force: true }));

async function run(command: string) {
  let asked = 0;
  const host = {
    decide: () => ({ permission: 'auto' as const, approvalRequired: false, reason: '' }),
    parkApproval: async () => {
      asked += 1;
      return { content: 'PARKED', isError: true };
    },
  } as never;
  const ctx = { root, runId: 'r-unreadable', autonomy: 'auto_safe_tools', emitRuntime: async () => {}, emit: () => {}, ledger: new Map(), readFiles: new Set(), artifacts: new Map() } as unknown as CodeAgentContext;
  const result = await runCommand(host, { id: 'c1', name: 'run_command', input: { command } }, ctx);
  return { result, asked };
}

describe('a command with a quote that is never closed', () => {
  it.each([
    [`node -e "const { listFor } = require('./topics.js'); process.exit(listFor('a') === 'b' ? 0 : 1);`],
    ["echo 'half"],
    ['touch made.txt; echo "half'],
  ])('is refused with the reason, unasked and unrun: %s', async (command) => {
    const { result, asked } = await run(command);
    expect(asked).toBe(0);
    expect(result).toMatchObject({ isError: true, recoverable: true });
    expect(result.content).toMatch(/^Command not run: the shell cannot read it \(unbalanced (?:double|single) quote\)/);
    expect(existsSync(path.join(root, 'made.txt'))).toBe(false);
  });

  it('runs nothing while the shell reads it, a substitution included', async () => {
    const made = path.join(root, 'made.txt');
    expect(await unreadableCommand(`echo $(touch ${made}) "half`, agentShell())).toContain('Command not run');
    expect(existsSync(made)).toBe(false);
  });

  it('still asks for a command that the shell can read, whatever the rules think of it', async () => {
    expect(await unreadableCommand('echo "whole"', agentShell())).toBeNull();
    expect((await run('rm -rf ../other')).asked).toBe(1);
  });

  it('says nothing when there is no shell to ask', async () => {
    expect(await unreadableCommand('echo "half', '/no/such/shell')).toBeNull();
  });
});
