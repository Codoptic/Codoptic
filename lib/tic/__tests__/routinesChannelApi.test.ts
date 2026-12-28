import { describe, expect, it } from 'vitest';
import { performTicAction } from '../api';
import { listRoutines } from '../routines';
import { firstTic } from '../store';
import { useStateDir } from './adversary-harness';

useStateDir();

describe('where a routine sends its result', () => {
  it('saves the choice made when it is created, and a later change', async () => {
    const { id: tic } = await firstTic();
    const made = await performTicAction({ do: 'routine.create', tic, title: 'Water', instruction: 'Remind me to drink water.', timing: { kind: 'daily', time: '15:00' }, channel: 'app' }, 'mac');
    expect(made).toMatchObject({ ok: true });
    const first = (await listRoutines(tic)).find((r) => r.title === 'Water')!;
    expect(first.channel).toBe('app');
    await performTicAction({ do: 'routine.channel', tic, id: first.id, channel: 'phone' }, 'mac');
    expect((await listRoutines(tic)).find((r) => r.id === first.id)!.channel).toBe('phone');
  });

  it('refuses a channel that does not exist', async () => {
    const { id: tic } = await firstTic();
    const out = await performTicAction({ do: 'routine.channel', tic, id: 'nope', channel: 'pigeon' as never }, 'mac');
    expect(out).not.toMatchObject({ ok: true });
  });
});
