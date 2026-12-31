/**
 * The claim check through the real turn: a scripted model writes the reply, fake tools record what really ran.
 * A claim with no matching action is corrected once; a report of mail someone else sent is left alone.
 */
import { describe, expect, it } from 'vitest';
import { runTic } from '../loop';
import { firstTic } from '../store';
import { call, clock, makeTool, Run, scripted, turn, useStateDir } from './adversary-harness';

useStateDir();

const deps = (tools: ReturnType<typeof makeTool>[], model: ReturnType<typeof scripted>['model'], now: () => number) => ({ tools, model, now });
const CORRECTION = 'Correction: that did not happen. No action was taken in this reply.';

/** One turn with no tool call, and the reply the person sees. */
async function replyWithoutTools(text: string, ask = 'please update me') {
  const tic = await firstTic();
  const runs: Run[] = [];
  const t = clock();
  const reply = await runTic(tic.id, { text: ask, via: 'mac' }, deps([makeTool('note_add', 'note', runs)], scripted([turn(text)]).model, t.now));
  expect(runs).toEqual([]);
  return reply?.text ?? '';
}

describe('a claim with no matching action in its turn is corrected (real turn, scripted model)', () => {
  it.each([
    ['Book the meeting for Friday at 10.', 'The meeting is booked for Friday at 10.'],
    ['Invite Dana.', 'The invitation has gone out to Dana.'],
    ['Install ffmpeg.', 'I have installed ffmpeg.'],
    ['Reply to Sam with a yes.', 'I replied to Sam and told them yes.'],
    ['Delete the file.', 'Deleted the file.'],
  ])('asked "%s", corrects: %s', async (ask, text) => {
    expect(await replyWithoutTools(text, ask)).toContain(CORRECTION);
  });
});

describe('a report of mail someone else sent is not corrected (real turn, no read tool ran)', () => {
  it('leaves the reply as the model wrote it', async () => {
    const text = 'An email was sent to all staff on Monday about parking.';
    expect(await replyWithoutTools(text, 'what happened with the parking email?')).toBe(text);
  });
});

describe('a claim is not corrected when the matching action really ran', () => {
  it('"I have installed ffmpeg." after the install tool succeeded', async () => {
    const tic = await firstTic();
    const runs: Run[] = [];
    const t = clock();
    const tools = [makeTool('install_app', 'note', runs)];
    const { model } = scripted([turn('', [call('i1', 'install_app', { name: 'ffmpeg' })]), turn('I have installed ffmpeg.')]);
    const reply = await runTic(tic.id, { text: 'install ffmpeg', via: 'mac' }, deps(tools, model, t.now));
    expect(runs.map((run) => run.tool)).toEqual(['install_app']);
    expect(reply?.text).toBe('I have installed ffmpeg.');
  });
});
