import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn, ProviderSession } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { SubagentRunner } from '../subagentRunner';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import type { CodeAgentContext, LedgerEntry } from '../tools/context';
import { alreadyRead } from './alreadyRead';
import { helperHome } from '../helperRetain';
import { loadTeam, recordTeamDecision } from '../team/teamStore';

// A helper that another helper starts is a member of the run's team, under the helper that started it. Real runner, real team
// file in a temporary state folder; only the model is stubbed.

vi.mock('@/lib/agent/providers', () => {
  const chatTurnWithTools = vi.fn();
  return {
    chatTurnWithTools,
    chatTurnWithToolsStream: async function* (...args: unknown[]) {
      const turn = await chatTurnWithTools(...args);
      if (turn.text) yield { type: 'text_delta', delta: turn.text };
      yield { type: 'final', turn };
    },
  };
});

const mockedTurn = vi.mocked(chatTurnWithTools);
const SESSION: ProviderSession = { id: 'openai', model: 'test', apiKey: '' };
const NAMES = ['CODOPTIC_STATE_DIR'] as const;
const saved = NAMES.map((name) => process.env[name]);
let dir: string;
let repo: string;

function git(cwd: string, args: string[]): void {
  const result = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
}
const finish = (summary: string): AssistantTurn => ({ text: '', stopReason: 'end_turn', toolCalls: [{ id: `done-${summary}`, name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary } }] });

beforeEach(() => {
  dir = mkdtempSync(path.join(process.cwd(), '.tmp-team-writer-'));
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  repo = path.join(dir, 'repo');
  mkdirSync(repo);
  git(repo, ['init', '-q', '-b', 'main']);
  writeFileSync(path.join(repo, 'README.md'), '# repo\n');
  git(repo, ['add', 'README.md']);
  git(repo, ['commit', '-q', '-m', 'base']);
  mockedTurn.mockReset();
  mockedTurn.mockImplementation(async () => finish('done'));
});

afterEach(() => {
  NAMES.forEach((name, i) => { if (saved[i] === undefined) delete process.env[name]; else process.env[name] = saved[i]; });
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

describe('a helper started by another helper is a member of the team, under its starter', () => {
  it('records the starter on the member, through the runner', async () => {
    const runId = 'run-nested-writer';
    const key = helperHome(runId, 's');
    recordTeamDecision(repo, key, { team: true, reason: 'Two separate modules', title: 'Parser work', runId });
    const parent = {
      root: repo, runId, projectId: 'p', sessionId: 's', autonomy: 'auto_safe_tools', emit: () => {}, emitRuntime: async () => {},
      ledger: new Map<string, LedgerEntry>(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: alreadyRead(),
      artifacts: new Map(), checkpoints: [], registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
    } as CodeAgentContext;
    const runner = new SubagentRunner(parent, SESSION, 'demo');
    try {
      const starter = await runner.spawn({ role: 'explorer', task: 'STARTER look at the parser', background: false });
      const writer = await runner.spawn({ role: 'implementer', task: 'NESTED write the tokenizer', callerId: starter.helperId });
      expect(writer.helperId).toBeDefined();
      const members = loadTeam(repo, key).team!.members;
      expect(members.map((member) => [member.helperId, member.startedBy])).toEqual([[starter.helperId, undefined], [writer.helperId, starter.helperId]]);
    } finally {
      runner.dispose();
    }
  });
});
