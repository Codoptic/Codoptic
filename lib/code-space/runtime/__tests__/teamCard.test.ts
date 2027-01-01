import { describe, expect, it } from 'vitest';
import { endedOutcome, teamCardOf } from '../team/teamCard';
import type { TeamRecord, TeamMail } from '../team/teamStore';
import type { HelperView } from '../helperBoard';
import { startedByWord } from '@/components/code-space/teamCardLines';

// The team card's rows: a team of two or more, a member's items from the task list while it runs and from the record once it
// has ended, how it ended from its footer, unread messages, and who can be messaged or stopped.

const team = (members: TeamRecord['members'], extra: Partial<TeamRecord> = {}): TeamRecord => ({
  runId: 'run:1:a', title: 'Fix the parser', mode: 'team', reason: 'Two separate modules', members, startedAt: 1, updatedAt: 2, ...extra,
});
const member = (helperId: string, items: string[] = []) => ({ helperId, role: `role ${helperId}`, items, files: [] });
const view = (id: string, extra: Partial<HelperView> = {}): HelperView => ({ id, role: `role ${id}`, task: 't', state: 'running', reported: false, ...extra });
const mail = (id: string, from: string, to: string, state: TeamMail['state']): TeamMail => ({ id, from, to, text: `msg ${id}`, state, sentAt: 1 });

describe('team card rows', () => {
  it('is only for a team of two or more members of this run', () => {
    const base = { runId: 'run:1:a', mail: [], helpers: [], boardItems: [], live: true };
    expect(teamCardOf({ ...base, team: team([member('h1')]) })).toBeUndefined();
    expect(teamCardOf({ ...base, team: team([member('h1'), member('h2')], { mode: 'one_agent' }) })).toBeUndefined();
    expect(teamCardOf({ ...base, team: team([member('h1'), member('h2')], { runId: 'run:0:b' }) })).toBeUndefined();
    expect(teamCardOf({ ...base, team: team([member('h1'), member('h2')]) })?.members).toHaveLength(2);
  });

  it('takes a running member\'s items from the task list owners, not from the record, and lists each item once', () => {
    const card = teamCardOf({
      runId: 'run:1:a', team: team([member('h1', ['t1', 't9']), member('h2')]), mail: [],
      helpers: [view('h1', { lastStep: 'Edited parser.ts' }), view('h2', { state: 'done', footer: 'Changed files: none.\nChecks: none recorded.' })],
      boardItems: [{ id: 't1', text: 'Write the tokenizer', owner: 'h1' }, { id: 't2', text: 'Done elsewhere', owner: 'h2' }],
      live: true,
    });
    const [first, second] = card!.members;
    expect(first!.items).toEqual(['Write the tokenizer']);
    expect(first!.doing).toBe('Edited parser.ts');
    // A running member's list comes from the owners alone: the record's t9 is not shown while it works.
    expect(second!.items).toEqual([]);
  });

  it('takes an ended member\'s items from the record, once, even when the task list still names it', () => {
    const card = teamCardOf({
      runId: 'run:1:a', team: team([member('h1', ['t1', 't1']), member('h2')]), mail: [],
      helpers: [view('h1', { state: 'done', footer: 'Changed files: a.ts.\nCheck passed: npm test.' }), view('h2', { state: 'running' })],
      boardItems: [{ id: 't1', text: 'Parser work', owner: 'h1' }],
      live: true,
    });
    expect(card!.members[0]!.items).toEqual(['Parser work']);
    expect(card!.members[0]!.outcome).toBe('Checks passed');
  });

  it('says how an ended member ended, from its footer: a failed check first, then what is not verified', () => {
    expect(endedOutcome('Changed files: a.ts.\nCheck failed: npm test.\nCheck passed: npm run lint.')).toBe('Check failed: npm test.');
    expect(endedOutcome('Changed files: a.ts.\nChecks: none recorded.\nNot verified: it changed files and no check passed.')).toBe('Not verified: it changed files and no check passed.');
    expect(endedOutcome('Checks: none recorded.')).toBe('No checks ran');
    expect(endedOutcome(undefined)).toBe('No record of its checks');
  });

  it('shows a member cut off by a restart as stopped by a restart, and a member with no start as failed', () => {
    const card = teamCardOf({
      runId: 'run:1:a', team: team([member('h1'), member('h2'), member('h3')]), mail: [],
      helpers: [view('h1', { state: 'cut_off' }), view('h2', { state: 'done', footer: 'Checks: none recorded.' })],
      boardItems: [], live: false,
    });
    expect(card!.members.map((row) => [row.state, row.outcome])).toEqual([['cut_off', 'Stopped by a restart'], ['done', 'No checks ran'], ['failed', 'Did not start']]);
    expect(card!.members.every((row) => !row.canStop && !row.canMessage)).toBe(true);
  });

  it('counts only messages to a member that nobody has read, and says which member waits for a file', () => {
    const card = teamCardOf({
      runId: 'run:1:a', team: team([member('h1'), member('h2')]),
      mail: [mail('m1', 'h2', 'h1', 'queued'), mail('m2', 'h2', 'h1', 'read'), mail('m3', 'h1', 'h2', 'queued'), mail('m4', 'lead', 'h2', 'undelivered')],
      helpers: [view('h1', { waitingFor: { file: 'src/a.ts', holder: 'h2', heldBy: 'role h2', since: 5 } }), view('h2')],
      boardItems: [], live: true,
    });
    expect(card!.members.map((row) => row.unread)).toEqual([1, 1]);
    expect(card!.unread).toBe(2);
    expect(card!.members[0]!.waitingFor).toEqual({ file: 'src/a.ts', holder: 'role h2', since: 5 });
    expect(card!.working).toBe(2);
    expect(card!.stoppable).toBe(2);
  });
});

describe('a writer started by a helper', () => {
  it('sits under the helper that started it, and says which helper that was', () => {
    const card = teamCardOf({
      runId: 'run:1:a', team: team([member('h1'), { ...member('h2'), startedBy: 'h1' }, member('h3')]), mail: [],
      helpers: [view('h1'), view('h2'), view('h3')], boardItems: [], live: true,
    });
    expect(card!.members.map((entry) => entry.helperId)).toEqual(['h1', 'h2', 'h3']);
    expect(card!.members[1]!.startedBy).toBe('h1');
    expect(card!.members[0]!.startedBy).toBeUndefined();
  });

  it('is listed after its starter even when the record lists it first, and a starter that is not on the team is not shown as one', () => {
    const card = teamCardOf({
      runId: 'run:1:a', team: team([{ ...member('h2'), startedBy: 'h1' }, member('h1'), { ...member('h3'), startedBy: 'h9' }]), mail: [],
      helpers: [view('h1'), view('h2'), view('h3')], boardItems: [], live: true,
    });
    expect(card!.members.map((entry) => entry.helperId)).toEqual(['h1', 'h2', 'h3']);
    expect(card!.members[1]!.startedBy).toBe('h1');
    expect(card!.members[2]!.startedBy).toBeUndefined();
  });
  it('says which helper started it, in the card\'s words, and says nothing for a helper the lead started', () => {
    const card = teamCardOf({
      runId: 'run:1:a', team: team([member('h1'), { ...member('h2'), startedBy: 'h1' }]), mail: [],
      helpers: [view('h1'), view('h2')], boardItems: [], live: true,
    });
    const [lead, writer] = card!.members;
    expect(startedByWord(writer!, card!.members)).toBe('Started by role h1');
    expect(startedByWord(lead!, card!.members)).toBeUndefined();
  });
});
