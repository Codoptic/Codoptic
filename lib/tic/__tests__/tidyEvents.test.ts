import { describe, expect, it } from 'vitest';
import { emitTicEvent, eventId, onTicEvent, type TicEvent } from '../events';

describe('the Tic event interface', () => {
  it('gives the same id for the same change, and delivers it once', async () => {
    const got: TicEvent[] = [];
    const off = onTicEvent((event) => { got.push(event); });
    const key = `watch_test_${Math.random()}|Invoice 1.pdf is new`;
    const first = await emitTicEvent({ kind: 'watch.changed', ticId: 'tic_ev', description: 'Invoice 1.pdf is new', key, at: 1 });
    const again = await emitTicEvent({ kind: 'watch.changed', ticId: 'tic_ev', description: 'Invoice 1.pdf is new', key, at: 2 });
    off();
    expect(first?.id).toBe(eventId('tic_ev', 'watch.changed', key));
    expect(again).toBeUndefined();
    expect(got.filter((event) => event.id === first?.id)).toHaveLength(1);
    expect(got[0]).toMatchObject({ kind: 'watch.changed', description: 'Invoice 1.pdf is new', at: 1, ticId: 'tic_ev' });
  });

  it('a listener that fails does not stop the others, and a removed listener is not told', async () => {
    const told: string[] = [];
    const broken = onTicEvent(() => { throw new Error('boom'); });
    const fine = onTicEvent((event) => { told.push(event.kind); });
    await emitTicEvent({ kind: 'tidy.finished', ticId: 'tic_ev2', description: 'Tidied 3 files', key: `run-${Math.random()}` });
    expect(told).toEqual(['tidy.finished']);
    broken();
    fine();
    const after: string[] = [];
    const late = onTicEvent((event) => { after.push(event.kind); });
    late();
    await emitTicEvent({ kind: 'meeting.prepared', ticId: 'tic_ev2', description: 'Prepared', key: `m-${Math.random()}` });
    expect(after).toEqual([]);
  });
});
