import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { TodoBoard } from '../todoBoard';
import type { CodeAgentContext, LedgerEntry } from '../toolExecutor';
import { ToolExecutor } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { helperHome } from '../helperRetain';
import { loadTeam, recordTeamDecision, recordTeamMember, saveTeam, teamFileOf } from '../team/teamStore';
import { alreadyRead } from './alreadyRead';

// A team belongs to one run of one conversation. A second plan in the same conversation starts with no members and its own
// start time; the same run (a later todo_write, or a restart of the run) keeps them.

const SESSION = 'sess-team-run';
let root: string;
let stateDir: string;
const previous = process.env.CODOPTIC_STATE_DIR;
const KEY = () => helperHome('run-a', SESSION);

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'team-run-root-'));
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'team-run-state-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
});
afterEach(async () => {
  vi.useRealTimers();
  if (previous === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previous;
  await rm(root, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
});

function ctxFor(runId: string, userRequest = 'Fix two modules.'): CodeAgentContext {
  return {
    root, runId, projectId: 'proj-1', sessionId: SESSION, autonomy: 'auto_safe_tools', userRequest,
    emit: () => {}, emitRuntime: async () => undefined,
    ledger: new Map<string, LedgerEntry>(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(),
    readFiles: alreadyRead(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
    todoBoard: new TodoBoard(runId),
  };
}

const plan = (title: string) => ({
  id: 'tw',
  name: 'todo_write',
  input: {
    todos: [{ id: 'a', text: 'Change the first module' }, { id: 'b', text: 'Change the second module' }],
    team: true, teamReason: 'Two modules with no shared file.', title,
  },
});

const member = (helperId: string) => ({ helperId, role: 'builder', items: [], files: [] });

describe('a team belongs to its run', () => {
  it('a second plan in the same conversation starts with no members and its own start time', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-01-01T10:00:00Z'));
    await new ToolExecutor().execute(plan('First plan'), ctxFor('run-a'));
    recordTeamMember(root, KEY(), member('h1'), 'run-a');
    recordTeamMember(root, KEY(), member('h2'), 'run-a');
    expect(loadTeam(root, KEY()).team?.members).toHaveLength(2);
    const firstStart = loadTeam(root, KEY()).team?.startedAt;

    vi.setSystemTime(new Date('2027-01-02T09:00:00Z'));
    await new ToolExecutor().execute(plan('Second plan'), ctxFor('run-b', 'Another task.'));
    const team = loadTeam(root, KEY()).team;
    expect(team?.members).toEqual([]);
    expect(team?.title).toBe('Second plan');
    expect(team?.runId).toBe('run-b');
    expect(team?.startedAt).toBeGreaterThan(firstStart ?? 0);
  });

  it('a later todo_write of the same run keeps its members and its start time', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-01-01T10:00:00Z'));
    await new ToolExecutor().execute(plan('Same plan'), ctxFor('run-a'));
    recordTeamMember(root, KEY(), member('h1'), 'run-a');
    const before = loadTeam(root, KEY()).team;

    vi.setSystemTime(new Date('2027-01-01T10:05:00Z'));
    await new ToolExecutor().execute(plan('Same plan'), ctxFor('run-a'));
    const after = loadTeam(root, KEY()).team;
    expect(after?.members.map((m) => m.helperId)).toEqual(['h1']);
    expect(after?.startedAt).toBe(before?.startedAt);
    expect(after?.runId).toBe('run-a');
  });

  it('a member named for an older run is not added to the record of the run now going', async () => {
    await new ToolExecutor().execute(plan('New plan'), ctxFor('run-b'));
    recordTeamMember(root, KEY(), member('h9'), 'run-a');
    expect(loadTeam(root, KEY()).team?.members).toEqual([]);
  });

  it('an old record without a run id loads and keeps its members for the run that wrote it', async () => {
    saveTeam(root, KEY(), {
      team: { title: 'Old', mode: 'team', reason: 'Old reason.', members: [member('h1')], startedAt: 1, updatedAt: 1 },
      mail: [],
    } as never);
    expect(loadTeam(root, KEY()).team?.members.map((m) => m.helperId)).toEqual(['h1']);
    await new ToolExecutor().execute(plan('Old plan'), ctxFor('run-a'));
    expect(loadTeam(root, KEY()).team?.members.map((m) => m.helperId)).toEqual(['h1']);
    expect(loadTeam(root, KEY()).team?.runId).toBe('run-a');
  });

  it('the team file is the conversation\'s own, whichever run wrote it last', () => {
    expect(teamFileOf(root, KEY())).toBe(teamFileOf(root, KEY()));
    recordTeamDecision(root, KEY(), { team: true, reason: 'x', title: 'y', runId: 'run-a' });
    expect(loadTeam(root, KEY()).team?.runId).toBe('run-a');
  });
});
