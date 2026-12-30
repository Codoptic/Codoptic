/** Files from a tool that ran after a yes go to the channel the request came from, as files from a tool that needed no yes do. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { answerApproval, runTic } from '../loop';
import { firstTic, readThread } from '../store';
import { deliverFiles } from '../deliverFiles';
import { call, clock, makeTool, Run, scripted, standardTools, turn, useStateDir } from './adversary-harness';
import { readState } from '../store';

vi.mock('../deliverFiles', () => ({ deliverFiles: vi.fn(async () => undefined) }));

useStateDir();
beforeEach(() => vi.mocked(deliverFiles).mockClear());

const FILE = { path: 'images/fox-1.png', mime: 'image/png', name: 'fox-1.png' };

async function askForPicture(decline = false) {
  const runs: Run[] = [];
  const tic = await firstTic();
  const t = clock();
  const make = makeTool('make_picture', 'send', runs, { preview: () => 'Make and send a picture', outcome: () => ({ text: 'Made one picture.', files: [FILE] }) });
  const tools = standardTools(runs, [make]);
  const { model } = scripted([turn('', [call('p1', 'make_picture', {})]), turn('Waiting for your yes.')]);
  await runTic(tic.id, { text: 'make a fox', via: 'telegram' }, { tools, model, now: t.now });
  const approval = (await readState(tic.id)).approvals.filter((item) => item.status === 'waiting').at(-1)!;
  const deps = { tools, model: scripted([turn('Done.')]).model, now: t.now };
  return { id: tic.id, runs, approval, deps, decline };
}

describe('files from an approved tool result', () => {
  it('sends the files to the channel the request came from once the person says yes', async () => {
    const { id, approval, deps } = await askForPicture();
    await answerApproval(id, approval.id, true, { via: 'telegram' }, deps);
    expect(deliverFiles).toHaveBeenCalledWith(id, 'telegram', [FILE]);
  });

  it('sends nothing when the person says no', async () => {
    const { id, approval, deps } = await askForPicture();
    await answerApproval(id, approval.id, false, { via: 'telegram' }, deps);
    expect(deliverFiles).not.toHaveBeenCalled();
  });

  it('keeps the files on the chat entry so the app can show them', async () => {
    const { id, approval, deps } = await askForPicture();
    await answerApproval(id, approval.id, true, { via: 'telegram' }, deps);
    const entries = await readThread(id);
    expect(entries.some((entry) => entry.files?.[0]?.path === FILE.path)).toBe(true);
  });
});
