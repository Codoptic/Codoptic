/** The same call three times in a row is stopped; a tool name that is not real gets the nearest real one; ordinary repeats pass. */
import { describe, expect, it } from 'vitest';
import { runTic } from '../loop';
import { firstTic, readThread } from '../store';
import { nearestName, REPEAT_STOPPED, RepeatCalls, unknownToolText } from '../repeatCalls';
import { call, clock, makeTool, Run, scripted, turn, useStateDir } from './adversary-harness';

useStateDir();

const toolTexts = async (id: string) => (await readThread(id)).filter((entry) => entry.role === 'tool').map((entry) => entry.text);

describe('the same call again and again', () => {
  it('is stopped on the third identical call in a row, and the earlier two run', async () => {
    const { id } = await firstTic();
    const runs: Run[] = [];
    const tools = [makeTool('file_read', 'read', runs)];
    const same = { path: 'notes.md' };
    const model = scripted([
      turn('', [call('c1', 'file_read', same)]),
      turn('', [call('c2', 'file_read', same)]),
      turn('', [call('c3', 'file_read', same)]),
      turn('', [call('c4', 'file_read', same)]),
      turn('Done.'),
    ]);
    await runTic(id, { text: 'read my notes', via: 'phone' }, { tools, model: model.model, now: clock().now });
    expect(runs).toHaveLength(2);
    expect((await toolTexts(id)).filter((text) => text === REPEAT_STOPPED)).toHaveLength(2);
  });

  it('a check asked twice with a changed input is not stopped, and two identical calls are fine', async () => {
    const { id } = await firstTic();
    const runs: Run[] = [];
    const tools = [makeTool('file_read', 'read', runs)];
    const model = scripted([
      turn('', [call('c1', 'file_read', { path: 'a.md' })]),
      turn('', [call('c2', 'file_read', { path: 'a.md' })]),
      turn('', [call('c3', 'file_read', { path: 'b.md' })]),
      turn('', [call('c4', 'file_read', { path: 'c.md' })]),
      turn('Done.'),
    ]);
    await runTic(id, { text: 'read the files', via: 'phone' }, { tools, model: model.model, now: clock().now });
    expect(runs).toHaveLength(4);
    expect(await toolTexts(id)).not.toContain(REPEAT_STOPPED);
  });
});

describe('a tool name that is not real', () => {
  it('is answered with the nearest real tool name', async () => {
    const { id } = await firstTic();
    const runs: Run[] = [];
    const tools = [makeTool('mail_send', 'send', runs)];
    const model = scripted([turn('', [call('c1', 'mail_sned', { to: 'sam' })]), turn('Sorry.')]);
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
  it('counts only calls in a row, and a different call starts the count again', () => {
    const guard = new RepeatCalls();
    expect([guard.next('a', { x: 1 }), guard.next('a', { x: 1 }), guard.next('b', {}), guard.next('a', { x: 1 }), guard.next('a', { x: 1 }), guard.next('a', { x: 1 })]).toEqual([false, false, false, false, false, true]);
  });

  it('treats the same input with its keys in another order as the same call', () => {
    const guard = new RepeatCalls();
    guard.next('t', { a: 1, b: 2 });
    guard.next('t', { b: 2, a: 1 });
    expect(guard.next('t', { a: 1, b: 2 })).toBe(true);
  });
});
