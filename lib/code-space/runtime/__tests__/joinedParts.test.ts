import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@/lib/agent/providers';
import { WAKE_HEADING } from '@/lib/code-space/clarificationAnswers';
import { saidOf } from '../changeAsked';
import { buildWorkState } from '../compactionEngine';
import { failureFromLeftOut } from '../mission/checkCopy';
import { formatMissionBlock, takeWork, type MissionRecord } from '../missionStore';
import { memoryNote, offerAgentNote, takeAgentNotes } from '../run/runNotes';

// Where parts that were built apart meet.

const mission = (ruledOut: MissionRecord['ruledOut'] = []): MissionRecord => ({
  version: 1, id: 'm', goal: 'Fix the parser', acceptance: [], decisions: [], directions: [], rejections: [], blockers: [], openQuestions: [],
  budget: { turnsUsed: 0, spendUsd: 0, wallMsUsed: 0, tokensUsed: 0 }, ruledOut, updatedAt: 0, seq: 1,
} as unknown as MissionRecord);
const call = (id: string, name: string, input: Record<string, unknown>): ChatMessage => ({ role: 'assistant', content: '', toolCalls: [{ id, name, input }] });
const result = (id: string, content: string): ChatMessage => ({ role: 'tool', content: '', toolResults: [{ toolCallId: id, content, isError: false }] });
const start: ChatMessage[] = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Fix the parser.' }];
const rejected = call('1', 'record_decision', { kind: 'decision', text: 'Rejected: a regex for quotes because it cannot nest' });

describe('ruled-out approaches in the goal record', () => {
  it('come from the thread at a compaction, from the run\'s own words too', () => {
    const record = mission();
    takeWork(record, buildWorkState([...start, rejected, result('1', 'ok'), { role: 'assistant', content: 'Ruled out: caching because it hid the bug' }]));
    expect(record.ruledOut.map((item) => item.approach)).toEqual(['a regex for quotes', 'caching']);
    expect(formatMissionBlock(record)).toContain('- caching: it hid the bug');
  });

  it('lose one that was tried again and passed its check', () => {
    const record = mission([{ approach: 'a regex for quotes', reason: 'it cannot nest' }]);
    takeWork(record, buildWorkState([
      ...start, rejected, result('1', 'ok'),
      call('2', 'edit_file', { edits: [{ path: 'src/parse.ts', search: 'a', replace: 'b', reason: 'a regex for quotes' }] }), result('2', 'applied'),
      call('3', 'run_command', { command: 'npm test' }), result('3', 'ok'),
    ]));
    expect(record.ruledOut).toEqual([]);
  });
});

it('a comment inside a wake message is not the person asking for a change', () => {
  const said = saidOf([
    { role: 'user', content: 'Open a pull request for this.' },
    { role: 'assistant', content: 'It is open.' },
    { role: 'user', content: `${WAKE_HEADING}\n\nA reviewer wrote: please change the title.` },
    { role: 'user', content: 'What did the reviewer say?' },
  ]);
  expect(said.map((item) => item.content)).toEqual(['Open a pull request for this.', 'It is open.', 'What did the reviewer say?']);
});

it('a check that needs git, in a copy without .git, could not be checked', () => {
  expect(failureFromLeftOut('fatal: not a git repository (or any of the parent directories): .git')).toBe(true);
  expect(failureFromLeftOut('AssertionError: expected "not a git repository" to be shown')).toBe(false);
});

it('the note about memories is given once in a run', () => {
  expect(offerAgentNote('joined-1', memoryNote(), 'memory')).toBe(true);
  expect(offerAgentNote('joined-1', memoryNote(), 'memory')).toBe(false);
  expect(takeAgentNotes('joined-1')).toHaveLength(1);
});
