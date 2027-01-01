import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { TodoBoard } from '../todoBoard';
import type { CodeAgentContext, LedgerEntry } from '../toolExecutor';
import { ToolExecutor } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { helperHome } from '../helperRetain';
import { loadTeam } from '../team/teamStore';
import { alreadyRead } from './alreadyRead';

// The lead's team decision rides on todo_write: team true or false with a short reason. The decision is recorded as the model gave
// it. No word of the person's request is read to make it, which the twelve sentences below check.

const SESSION = 'sess-team-decision';
let root: string;
let stateDir: string;
const previous = process.env.CODOPTIC_STATE_DIR;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'team-decision-root-'));
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'team-decision-state-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
});
afterEach(async () => {
  if (previous === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previous;
  await rm(root, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
});

function leadCtx(userRequest: string): CodeAgentContext {
  return {
    root, runId: 'run-decision', projectId: 'proj-1', sessionId: SESSION, autonomy: 'auto_safe_tools', userRequest,
    emit: () => {}, emitRuntime: async () => undefined,
    ledger: new Map<string, LedgerEntry>(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(),
    readFiles: alreadyRead(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
    todoBoard: new TodoBoard('run-decision'),
  };
}

const plan = (input: Record<string, unknown>) => ({
  id: 'tw',
  name: 'todo_write',
  input: {
    todos: [{ id: 'a', text: 'Change the first module' }, { id: 'b', text: 'Change the second module' }],
    ...input,
  },
});

describe('the lead\'s team decision on a plan', () => {
  it('records a team, with its reason and the plan\'s title', async () => {
    const reply = await new ToolExecutor().execute(plan({ team: true, teamReason: 'Two modules with no shared file.', title: 'Fix two modules' }), leadCtx('Fix two modules.'));
    expect(reply.isError).toBeFalsy();
    expect(reply.content).toContain('Team: yes. Two modules with no shared file.');
    expect(loadTeam(root, helperHome('run-decision', SESSION)).team).toMatchObject({ title: 'Fix two modules', mode: 'team', reason: 'Two modules with no shared file.' });
  });

  it('records one agent when the steps depend on each other', async () => {
    await new ToolExecutor().execute(plan({ team: false, teamReason: 'Each step needs the last.', title: 'Chain' }), leadCtx('Do the chain.'));
    expect(loadTeam(root, helperHome('run-decision', SESSION)).team).toMatchObject({ mode: 'one_agent', reason: 'Each step needs the last.', title: 'Chain' });
  });

  it('records nothing for a plan with no decision, so an old conversation behaves as before', async () => {
    const reply = await new ToolExecutor().execute(plan({}), leadCtx('Fix it.'));
    expect(reply.isError).toBeFalsy();
    expect(reply.content).not.toContain('Team:');
    expect(loadTeam(root, helperHome('run-decision', SESSION)).team).toBeUndefined();
  });

  it('refuses nothing on the decision alone: a non-boolean team is ignored, not read as yes', async () => {
    await new ToolExecutor().execute(plan({ team: 'yes' }), leadCtx('Fix it.'));
    expect(loadTeam(root, helperHome('run-decision', SESSION)).team).toBeUndefined();
  });

  it('never reads the person\'s words: twelve requests with team words in them follow the model\'s answer', async () => {
    const sentences = [
      'Add a team page to the site.',
      'Our team uses Postgres for this.',
      'One agent per region, please.',
      'Make a team card for the dashboard.',
      'Can the team lead review the draft?',
      'Ask the team about the deadline.',
      'Team size is five people.',
      'I want one agent to handle the login bug.',
      'Set up the team chat channel.',
      'Teams should see the report.',
      'Use a single agent, not a team, for this small fix.',
      'The team works in Sydney.',
    ];
    // The model's answer alternates whatever the sentence says, so a reader of the words would be caught out either way.
    for (const [index, sentence] of sentences.entries()) {
      const team = index % 2 === 0;
      const reply = await new ToolExecutor().execute(plan({ team, teamReason: team ? 'Two modules with no shared file.' : 'Each step needs the last.', title: 'Plan' }), leadCtx(sentence));
      expect(reply.isError).toBeFalsy();
      expect(loadTeam(root, helperHome('run-decision', SESSION)).team?.mode).toBe(team ? 'team' : 'one_agent');
    }
  });
});
