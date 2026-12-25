import { describe, expect, it } from 'vitest';
import { summariseRun } from '../runSnapshot';

const ev = (type: string, payload: unknown, sequence: number) => ({ type, payload, sequence });

describe('summariseRun', () => {
  it('takes the latest answer, the files of the completed run and the latest check per command', () => {
    const snapshot = summariseRun([
      ev('plan.updated', { phase: 'planning' }, 1),
      ev('validation.started', { command: 'npm test' }, 2),
      ev('validation.failed', { command: 'npm test', status: 'failed', reason: 'two tests failed' }, 3),
      ev('message.assistant.completed', { content: 'First try.' }, 4),
      ev('validation.completed', { command: 'npm test', status: 'passed' }, 5),
      ev('message.assistant.completed', { content: 'Tests pass now.' }, 6),
      ev('run.completed', { status: 'verified', filesChanged: ['src/a.ts', 'src/b.ts'] }, 7),
    ]);
    expect(snapshot).toEqual({
      lastSequence: 7,
      phase: 'planning',
      latestSummary: 'Tests pass now.',
      changedFiles: ['src/a.ts', 'src/b.ts'],
      checks: [{ command: 'npm test', status: 'passed' }],
    });
  });

  it('redacts secrets and caps the text it returns', () => {
    const secret = 'sk-' + 'a'.repeat(40);
    const snapshot = summariseRun([ev('message.assistant.completed', { content: `key ${secret} ${'x'.repeat(5000)}` }, 1)]);
    expect(snapshot.latestSummary).not.toContain(secret);
    expect(snapshot.latestSummary!.length).toBeLessThanOrEqual(2000);
  });

  it('falls back to the completion summary, and reports nothing when a run has said nothing', () => {
    expect(summariseRun([ev('run.completed', { status: 'needs_review', summary: 'Left for you to check.' }, 1)]).latestSummary).toBe('Left for you to check.');
    expect(summariseRun([]).latestSummary).toBeNull();
  });

  it('ignores events with a missing or wrong shape rather than failing', () => {
    const snapshot = summariseRun([ev('validation.completed', null, 1), ev('run.completed', { filesChanged: [42, 'ok.ts'] }, 2)]);
    expect(snapshot.checks).toEqual([]);
    expect(snapshot.changedFiles).toEqual(['ok.ts']);
  });
});
