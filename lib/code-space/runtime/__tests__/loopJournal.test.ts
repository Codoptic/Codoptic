import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CodeAgentContext } from '../tools/context';
import { commandsSince, forgetRunCommands, noteRunCommand } from '../loopJournal/evidence';
import { decideRound, dueStage, emptyJournal, hasEvidence, journalDigest, loopHoldNote, nextAnswer, recordEntry, STAGES, type Journal } from '../loopJournal/journal';
import { loopJournalTool } from '../loopJournal/tool';
import { changeJournal, loadJournal } from '../loopJournal/store';

const NOW = Date.parse('2026-12-27T09:00:00Z');
const SESSION = 'loop-s1';
let dir: string;
const saved = process.env.CODOPTIC_STATE_DIR;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'loopjournal-'));
  process.env.CODOPTIC_STATE_DIR = dir;
  forgetRunCommands(SESSION);
});
afterEach(async () => {
  if (saved === undefined) delete process.env.CODOPTIC_STATE_DIR; else process.env.CODOPTIC_STATE_DIR = saved;
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

const ctx = (extra: Partial<CodeAgentContext> = {}) => ({ root: dir, runId: 'run-j', sessionId: SESSION, projectId: 'p', ...extra }) as CodeAgentContext;
const call = (input: Record<string, unknown>, extra?: Partial<CodeAgentContext>) => loopJournalTool({ id: '1', name: 'loop_journal', input }, ctx(extra));
const summary = (stage: string) => `${stage}: checked src/app.ts and 3 files, result recorded`;

/** Runs one full round through the pure functions, with a command for each stage that needs one. */
function fullRound(journal: Journal, at: number, revalidate: Partial<{ acceptance: string; open: number; signature: string }> = {}): Journal {
  let j = journal;
  for (const stage of STAGES) {
    noteRunCommand(SESSION, 'npm test', 0, at);
    const input = stage === 'Evaluate' || stage === 'Audit' ? { findings: 0 } : stage === 'Revalidate' ? { acceptance: revalidate.acceptance ?? 'pass', open: revalidate.open ?? 0, signature: revalidate.signature } : {};
    const out = recordEntry(j, { stage, summary: summary(stage), ...input }, (since) => commandsSince(SESSION, since), 'run-j', at);
    if (!out.ok) throw new Error(`${stage}: ${out.reason}`);
    j = out.value.journal;
  }
  return j;
}

describe('stage order', () => {
  it('starts at Investigate and refuses a stage out of turn', () => {
    const j = emptyJournal(SESSION, NOW);
    expect(nextAnswer(j, NOW).stage).toBe('Investigate');
    const out = recordEntry(j, { stage: 'Test', summary: 'npm test ran 12 tests' }, () => [], 'r', NOW);
    expect(out).toMatchObject({ ok: false });
    expect((out as { reason: string }).reason).toMatch(/out of order: Investigate is next/);
  });

  it('walks all ten stages in order and closes the round on Revalidate', () => {
    noteRunCommand(SESSION, 'npm test', 0, NOW);
    const j = fullRound(emptyJournal(SESSION, NOW), NOW);
    expect(j.rounds[0]!.entries.map((entry) => entry.stage)).toEqual([...STAGES]);
    expect(dueStage(j.rounds[0]!)).toBeUndefined();
    expect(nextAnswer(j, NOW).round).toBe(2);
  });
});

describe('evidence', () => {
  it('refuses an empty or evidence-free summary', () => {
    const j = emptyJournal(SESSION, NOW);
    expect(recordEntry(j, { stage: 'Investigate', summary: '   ' }, () => [], 'r', NOW).ok).toBe(false);
    const vague = recordEntry(j, { stage: 'Investigate', summary: 'looks good to me' }, () => [], 'r', NOW);
    expect(vague).toMatchObject({ ok: false });
    expect(hasEvidence('looks good to me')).toBe(false);
    expect(hasEvidence('Read src/app.ts: 4 handlers')).toBe(true);
  });

  it('refuses a test result that no command backs', () => {
    let j = emptyJournal(SESSION, NOW);
    j = (recordEntry(j, { stage: 'Investigate', summary: 'Read src/app.ts and 2 tests' }, () => [], 'r', NOW) as { ok: true; value: { journal: Journal } }).value.journal;
    j = (recordEntry(j, { stage: 'Design', summary: 'Keep the handler, skip a rewrite (2 options)' }, () => [], 'r', NOW) as { ok: true; value: { journal: Journal } }).value.journal;
    j = (recordEntry(j, { stage: 'Implement', summary: 'Edited src/app.ts, 12 lines' }, () => [], 'r', NOW) as { ok: true; value: { journal: Journal } }).value.journal;
    const noCommand = recordEntry(j, { stage: 'Execute', summary: 'The server starts and answers 200 OK' }, () => [], 'r', NOW);
    expect(noCommand.ok).toBe(false);
    expect((noCommand as { reason: string }).reason).toMatch(/No command ran/);
  });

  it('attaches the run\'s own command and exit status to a stage that runs one, and ignores what the summary claims', () => {
    noteRunCommand(SESSION, 'npx vitest run src/app', 1, NOW);
    let j = emptyJournal(SESSION, NOW);
    for (const stage of ['Investigate', 'Design', 'Implement'] as const) j = (recordEntry(j, { stage, summary: summary(stage) }, () => [], 'r', NOW) as { ok: true; value: { journal: Journal } }).value.journal;
    // The summary says it passed; the run's record says it exited 1, and that is what is attached.
    const out = recordEntry(j, { stage: 'Execute', summary: 'npx vitest run src/app passed with 0 failures (exit 0)' }, (since) => commandsSince(SESSION, since), 'r', NOW);
    expect(out.ok).toBe(true);
    const evidence = (out as { ok: true; value: { entry: { evidence: Array<{ command: string; exitCode: number | null }> } } }).value.entry.evidence;
    expect(evidence).toEqual([expect.objectContaining({ command: 'npx vitest run src/app', exitCode: 1 })]);
  });

  it('takes a plain summary for a stage that carries its own command, and says what each command showed', () => {
    let j = emptyJournal(SESSION, NOW);
    for (const stage of STAGES) {
      noteRunCommand(SESSION, 'npm run typecheck', 0, NOW);
      noteRunCommand(SESSION, 'npm test', 1, NOW);
      const input = stage === 'Revalidate' ? { summary: 'Ran the typecheck and the tests again', acceptance: 'pass', open: 0 } : { summary: stage === 'Test' ? 'Ran the tests' : summary(stage), findings: 0 };
      const out = recordEntry(j, { stage, ...input }, (since) => commandsSince(SESSION, since), 'run-j', NOW);
      if (!out.ok) {
        // A pass over the project's failing npm test is refused (W2.4): the round stays open.
        expect(stage).toBe('Revalidate');
        expect(out.reason).toMatch(/npm test/);
        return;
      }
      j = out.value.journal;
    }
    throw new Error('the pass over a failing npm test was accepted');
  });

  it('accepts the same round when the pass names the failing npm test as old, and lists it as excused', () => {
    let j = emptyJournal(SESSION, NOW);
    for (const stage of STAGES) {
      noteRunCommand(SESSION, 'npm run typecheck', 0, NOW);
      noteRunCommand(SESSION, 'npm test', 1, NOW);
      const input = stage === 'Revalidate' ? { summary: 'Ran the typecheck; npm test was already failing before the work, so it is old', acceptance: 'pass', open: 0 } : { summary: stage === 'Test' ? 'Ran the tests' : summary(stage), findings: 0 };
      const out = recordEntry(j, { stage, ...input }, (since) => commandsSince(SESSION, since), 'run-j', NOW);
      if (!out.ok) throw new Error(out.reason);
      j = out.value.journal;
    }
    const decided = decideRound(j, NOW);
    expect(decided).toMatchObject({ ok: true, value: { decision: 'complete' } });
    expect((decided as { value: { note: string } }).value.note).toBe('Round 1 passed: npm run typecheck exited 0, and npm test ended with 1. Excused, failing before the work: npm test.');
  });

  it('refuses a pass whose command did not exit 0', () => {
    let j = emptyJournal(SESSION, NOW);
    noteRunCommand(SESSION, 'npm test', 1, NOW);
    for (const stage of STAGES.slice(0, 9)) {
      const input = stage === 'Evaluate' || stage === 'Audit' ? { findings: 0 } : {};
      j = (recordEntry(j, { stage, summary: summary(stage), ...input }, (s) => commandsSince(SESSION, s), 'r', NOW) as { ok: true; value: { journal: Journal } }).value.journal;
    }
    const pass = recordEntry(j, { stage: 'Revalidate', summary: 'npm test: 12 passed in 3 s', acceptance: 'pass', open: 0 }, (s) => commandsSince(SESSION, s), 'r', NOW);
    expect(pass).toMatchObject({ ok: false });
    expect((pass as { reason: string }).reason).toMatch(/exited 0/);
  });
});

describe('completion and repeated failures', () => {
  it('holds an open round that has no decision yet, and lets a complete round finish', () => {
    const open = emptyJournal(SESSION, NOW);
    open.rounds = [{ n: 1, startedAt: NOW, entries: [] }];
    expect(loopHoldNote(open)).toMatch(/still open: record Investigate next/);
    const passing = fullRound(emptyJournal(SESSION, NOW), NOW);
    expect(loopHoldNote(passing)).toMatch(/still open: decide this round/);
    const done = (decideRound(passing, NOW) as { value: { journal: Journal } }).value.journal;
    expect(loopHoldNote(done)).toBeNull();
  });

  it('completes only with a passing Revalidate in the same round', () => {
    const noRound = decideRound(emptyJournal(SESSION, NOW), NOW);
    expect(noRound.ok).toBe(false);
    const failing = fullRound(emptyJournal(SESSION, NOW), NOW, { acceptance: 'fail', open: 2, signature: 'auth.test: token' });
    expect(decideRound(failing, NOW)).toMatchObject({ ok: true, value: { decision: 'continue' } });
    const passing = fullRound(emptyJournal(SESSION, NOW), NOW);
    expect(decideRound(passing, NOW)).toMatchObject({ ok: true, value: { decision: 'complete' } });
  });

  it('asks for a different approach when the same signature fails in two rounds, and does not end the run', () => {
    let j = fullRound(emptyJournal(SESSION, NOW), NOW, { acceptance: 'fail', open: 1, signature: 'auth.test: token expired' });
    j = (decideRound(j, NOW) as { value: { journal: Journal } }).value.journal;
    j = fullRound(j, NOW + 1000, { acceptance: 'fail', open: 1, signature: 'auth.test: token expired' });
    const out = decideRound(j, NOW + 1000);
    expect(out).toMatchObject({ ok: true, value: { decision: 'change_approach' } });
    expect((out as { value: { note: string } }).value.note).toMatch(/different approach/);
  });

  it('refuses a pass that still has open findings', () => {
    const j = emptyJournal(SESSION, NOW);
    noteRunCommand(SESSION, 'npm test', 0, NOW);
    const out = recordEntry(j, { stage: 'Revalidate', summary: 'npm test passed 12 of 12', acceptance: 'pass', open: 2 }, (s) => commandsSince(SESSION, s), 'r', NOW);
    expect(out.ok).toBe(false);
  });
});

describe('the tool, on disk', () => {
  it('records through the tool, survives a reload, and folds into the compaction digest', async () => {
    noteRunCommand(SESSION, 'npm test', 0, Date.now());
    const first = await call({ do: 'record', stage: 'Investigate', summary: 'Read 3 files and the failing test output' });
    expect(first.isError).toBeFalsy();
    expect(first.content).toMatch(/Recorded Investigate in round 1/);
    const refused = await call({ do: 'record', stage: 'Test', summary: 'Ran npm test: 12 passed' });
    expect(refused.isError).toBe(true);
    // A fresh read of the file: the state is on disk, not in memory.
    const reloaded = await loadJournal(SESSION);
    expect(reloaded.rounds[0]!.entries.map((entry) => entry.stage)).toEqual(['Investigate']);
    expect(journalDigest(reloaded)).toMatch(/Round 1: Investigate/);
    const shown = await call({ do: 'show' });
    expect(shown.content).toMatch(/\| 1 \| Investigate \|/);
  });

  it('lets a helper keep its own journal, and refuses an unknown action', async () => {
    const helper = { isSubagent: true, journalId: `${SESSION}/helper/h1` };
    const next = await call({ do: 'next' }, helper);
    expect(next.isError).toBeFalsy();
    expect(next.content).toMatch(/Investigate/);
    noteRunCommand(helper.journalId, 'npm test', 0, Date.now());
    const recorded = await call({ do: 'record', stage: 'Investigate', summary: summary('Investigate') }, helper);
    expect(recorded.isError).toBeFalsy();
    expect((await loadJournal(helper.journalId)).rounds[0]!.entries.map((entry) => entry.stage)).toEqual(['Investigate']);
    expect((await loadJournal(SESSION)).rounds).toEqual([]);
    expect((await call({ do: 'dance' })).isError).toBe(true);
  });

  it('records a stage sent as "next", so a model that uses the wrong word does not loop', async () => {
    noteRunCommand(SESSION, 'npm test', 0, Date.now());
    const sent = await call({ do: 'next', stage: 'Investigate', summary: summary('Investigate') });
    expect(sent.content).toMatch(/Recorded Investigate in round 1/);
    expect((await loadJournal(SESSION)).rounds[0]!.entries.map((entry) => entry.stage)).toEqual(['Investigate']);
    // Asking what is due, with no summary, records nothing; a wrong stage is refused out loud.
    expect((await call({ do: 'next', stage: 'Design' })).content).not.toMatch(/Recorded/);
    expect((await call({ do: 'next', stage: 'Test', summary: summary('Test') })).isError).toBe(true);
    expect((await loadJournal(SESSION)).rounds[0]!.entries).toHaveLength(1);
  });

  it('decides at Revalidate and says to finish, so a passed round does not lead into another for ever', async () => {
    let last = '';
    for (const stage of STAGES) {
      noteRunCommand(SESSION, 'npm test', 0, Date.now());
      const extra = stage === 'Revalidate' ? { acceptance: 'pass', open: 0 } : { findings: 0 };
      last = (await call({ do: 'record', stage, summary: summary(stage), ...extra })).content;
    }
    expect(last).toMatch(/Round 1 is complete/);
    expect(last).toMatch(/call attempt_completion/);
    expect(last).not.toMatch(/Round 2: start with Investigate/);
    expect((await loadJournal(SESSION)).rounds[0]!.decision).toBe('complete');
    expect((await call({ do: 'next' })).content).toMatch(/call attempt_completion/);
    // A new round is still allowed for new work, with a plain reminder that the last one passed.
    const again = await call({ do: 'record', stage: 'Investigate', summary: summary('Investigate') });
    expect(again.content).toMatch(/Round 1 already passed/);
  });

  // Hard benchmark of 1 January 2027: a stage per reply, and "next" between them, took up to 1,060 of a run's 2,700 seconds.
  it('takes several stages in one call, each held to the same rules, and keeps those before a refused one', async () => {
    noteRunCommand(SESSION, 'npm test', 0, Date.now());
    const stages = STAGES.map((stage) => ({ stage, summary: summary(stage), findings: 0, ...(stage === 'Revalidate' ? { acceptance: 'pass', open: 0 } : {}) }));
    const whole = await call({ do: 'record', stages });
    expect(whole.isError).toBeFalsy();
    expect(whole.content).toMatch(/Recorded Investigate.*Recorded Revalidate/s);
    expect(whole.content).toMatch(/Round 1 is complete/);
    expect((await loadJournal(SESSION)).rounds[0]!.decision).toBe('complete');

    const part = await call({ do: 'record', stages: [{ stage: 'Investigate', summary: summary('Investigate') }, { stage: 'Design', summary: 'looks good' }, { stage: 'Implement', summary: summary('Implement') }] });
    expect(part.isError).toBe(true);
    expect(part.content).toMatch(/Recorded Investigate in round 2/);
    expect(part.content).toMatch(/Design summary names no evidence/);
    expect((await loadJournal(SESSION)).rounds[1]!.entries.map((entry) => entry.stage)).toEqual(['Investigate']);
  });

  // The round opened with its first record, so work done before it had no command behind it, and every such call was refused.
  it('counts the commands that ran before the call, and none from before the round before', async () => {
    const now = vi.spyOn(Date, 'now');
    try {
      now.mockReturnValue(NOW);
      noteRunCommand(SESSION, 'npm test', 0);
      now.mockReturnValue(NOW + 60_000);
      const stages = STAGES.map((stage) => ({ stage, summary: summary(stage), findings: 0, ...(stage === 'Revalidate' ? { acceptance: 'pass', open: 0 } : {}) }));
      expect((await call({ do: 'record', stages })).content).toMatch(/Round 1 is complete/);
      now.mockReturnValue(NOW + 120_000);
      const stale = await call({ do: 'record', stages });
      expect(stale.isError).toBe(true);
      expect(stale.content).toMatch(/No command ran in this conversation since round 1 ended/);
      noteRunCommand(SESSION, 'npm run build', 0);
      now.mockReturnValue(NOW + 180_000);
      expect((await call({ do: 'record', stages: stages.slice(3) })).content).toMatch(/npm run build exited 0/);
    } finally {
      now.mockRestore();
    }
  });

  it('does not pass on a command that failed when it ran last', async () => {
    noteRunCommand(SESSION, 'npm test', 0);
    noteRunCommand(SESSION, 'npm test', 1);
    const stages = STAGES.map((stage) => ({ stage, summary: summary(stage), findings: 0, ...(stage === 'Revalidate' ? { acceptance: 'pass', open: 0 } : {}) }));
    const out = await call({ do: 'record', stages });
    expect(out.isError).toBe(true);
    expect(out.content).toMatch(/A pass needs a command in this round that exited 0 when it last ran/);
    noteRunCommand(SESSION, 'npm test', 0);
    expect((await call({ do: 'record', stages: stages.slice(-1) })).content).toMatch(/Round 1 is complete/);
  });

  it('takes the stages written as text, as some models send a list', async () => {
    const out = await call({ do: 'record', stages: JSON.stringify([{ stage: 'Investigate', summary: summary('Investigate') }, { stage: 'Design', summary: summary('Design') }]) });
    expect(out.isError).toBeFalsy();
    expect(out.content).toMatch(/Recorded Design in round 1/);
    expect((await call({ do: 'record', stages: 'Implement and Test' })).content).toMatch(/stages must be a list/);
  });

  it('never closes one round and opens the next in the same call', async () => {
    noteRunCommand(SESSION, 'npm test', 0, Date.now());
    const round = STAGES.map((stage) => ({ stage, summary: summary(stage), findings: 0, ...(stage === 'Revalidate' ? { acceptance: 'pass', open: 0 } : {}) }));
    const out = await call({ do: 'record', stages: [...round, round[0]] });
    expect((await loadJournal(SESSION)).rounds).toHaveLength(1);
    expect(out.content).toMatch(/after Revalidate/);
  });

  it('says once that the stages may go together', async () => {
    expect((await call({ do: 'next' })).content).toMatch(/"stages"/);
  });

  it('decide through the tool refuses before a Revalidate', async () => {
    const out = await call({ do: 'decide' });
    expect(out.isError).toBe(true);
    await changeJournal(SESSION, () => undefined);
  });
});
