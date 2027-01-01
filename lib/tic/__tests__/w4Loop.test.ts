/** The same call three times in a row is stopped; a tool name that is not real gets the nearest real one; ordinary repeats pass. */
import { describe, expect, it } from 'vitest';
import { runTic } from '../loop';
import { firstTic, readThread } from '../store';
import { nearestName, REPEAT_STOPPED, RepeatCalls, unknownToolText } from '../repeatCalls';
import { call, clock, makeTool, Run, scripted as scripted_model, turn, useStateDir } from './adversary-harness';

useStateDir();

const toolTexts = async (id: string) => (await readThread(id)).filter((entry) => entry.role === 'tool').map((entry) => entry.text);

describe('the same call again and again', () => {
  /** A tool whose result is the next line of `results`, so a test chooses whether the result moves on or stays the same. */
  const scripted = (name: string, results: string[], runs: Run[]) => {
    let next = 0;
    return makeTool(name, 'read', runs, { outcome: () => ({ text: results[Math.min(next++, results.length - 1)]! }) });
  };
  const calls = (name: string, input: Record<string, unknown>, count: number) =>
    Array.from({ length: count }, (_, index) => turn('', [call(`c${index}`, name, input)]));

  it('is stopped only when the third identical run got the same result, so the fourth does not run', async () => {
    const { id } = await firstTic();
    const runs: Run[] = [];
    const tools = [scripted('file_read', ['Same file.', 'Same file.', 'Same file.'], runs)];
    const model = scripted_model([...calls('file_read', { path: 'notes.md' }, 4), turn('Done.')]);
    await runTic(id, { text: 'read my notes', via: 'phone' }, { tools, model: model.model, now: clock().now });
    expect(runs).toHaveLength(3);
    expect(await toolTexts(id)).toContain(REPEAT_STOPPED);
  });

  it('a scroll, a key press, a wait and a job status that changes all go on', async () => {
    const { id } = await firstTic();
    const runs: Run[] = [];
    const tools = [
      scripted('scroll', ['Scrolled to 200px.', 'Scrolled to 400px.', 'Scrolled to 600px.'], runs),
      scripted('key_press', ['Pressed Down. Item 2.', 'Pressed Down. Item 3.', 'Pressed Down. Item 4.'], runs),
      scripted('wait', ['Waited 5 s.', 'Waited 10 s.', 'Waited 15 s.'], runs),
      scripted('job_status', ['Running, 10 of 40.', 'Running, 20 of 40.', 'Done, 40 of 40.'], runs),
    ];
    const model = scripted_model([
      ...calls('scroll', { by: 200 }, 3),
      ...calls('key_press', { key: 'Down' }, 3),
      ...calls('wait', { seconds: 5 }, 3),
      ...calls('job_status', { job: 'j1' }, 3),
      turn('Done.'),
    ]);
    await runTic(id, { text: 'work the page', via: 'phone' }, { tools, model: model.model, now: clock().now });
    expect(runs).toHaveLength(12);
    expect(await toolTexts(id)).not.toContain(REPEAT_STOPPED);
  });

  it('an unchanged failing read is stopped', async () => {
    const { id } = await firstTic();
    const runs: Run[] = [];
    const tools = [scripted('file_read', ['Not found.', 'Not found.', 'Not found.', 'Not found.'], runs)];
    const model = scripted_model([...calls('file_read', { path: 'gone.md' }, 4), turn('Sorry.')]);
    await runTic(id, { text: 'read gone.md', via: 'phone' }, { tools, model: model.model, now: clock().now });
    expect(runs).toHaveLength(3);
  });
});

describe('a tool name that is not real', () => {
  it('is answered with the nearest real tool name', async () => {
    const { id } = await firstTic();
    const runs: Run[] = [];
    const tools = [makeTool('mail_send', 'send', runs)];
    const model = scripted_model([turn('', [call('c1', 'mail_sned', { to: 'sam' })]), turn('Sorry.')]);
    await runTic(id, { text: 'mail Sam', via: 'phone' }, { tools, model: model.model, now: clock().now });
    expect(runs).toHaveLength(0);
    expect(await toolTexts(id)).toContain('There is no tool called mail_sned. Did you mean mail_send?');
  });

  it('with no close name says only that there is no such tool', () => {
    expect(unknownToolText('zzqx', ['mail_send', 'file_read'])).toBe('There is no tool called zzqx.');
    expect(nearestName('weather', ['mail_send'])).toBeUndefined();
    expect(nearestName('mail_sned', ['mail_send', 'file_read'])).toBe('mail_send');
  });
});

describe('RepeatCalls', () => {
  it('blocks only after three runs of the same call with the same result', () => {
    const guard = new RepeatCalls();
    guard.note('a', { x: 1 }, 'same');
    guard.note('a', { x: 1 }, 'same');
    expect(guard.blocked('a', { x: 1 })).toBe(false);
    guard.note('a', { x: 1 }, 'same');
    expect(guard.blocked('a', { x: 1 })).toBe(true);
    expect(guard.blocked('b', {})).toBe(false);
  });

  it('a changed result, or a different call in between, lets the next one run', () => {
    const moved = new RepeatCalls();
    moved.note('a', { x: 1 }, 'one');
    moved.note('a', { x: 1 }, 'one');
    moved.note('a', { x: 1 }, 'two');
    expect(moved.blocked('a', { x: 1 })).toBe(false);
    const between = new RepeatCalls();
    between.note('a', { x: 1 }, 'same');
    between.note('b', {}, 'other');
    between.note('a', { x: 1 }, 'same');
    expect(between.blocked('a', { x: 1 })).toBe(false);
  });

  it('treats the same input with its keys in another order as the same call', () => {
    const guard = new RepeatCalls();
    guard.note('t', { a: 1, b: 2 }, 'same');
    guard.note('t', { b: 2, a: 1 }, 'same');
    guard.note('t', { a: 1, b: 2 }, 'same');
    expect(guard.blocked('t', { b: 2, a: 1 })).toBe(true);
  });
});
