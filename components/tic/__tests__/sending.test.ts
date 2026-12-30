// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { heldByServer, orphaned, ORPHAN_MS } from '../sending';
import { readSending, writeSending } from '../drafts';

describe('words still on their way', () => {
  it('is held only once the server shows the message, in the thread or the queue', () => {
    expect(heldByServer('pending-1', [{ id: 'e1', clientId: 'pending-1' } as never], [])).toBe(true);
    expect(heldByServer('pending-1', [], [{ id: 'q1', clientId: 'pending-1' } as never])).toBe(true);
    expect(heldByServer('pending-1', [{ id: 'e1' } as never], [])).toBe(false);
  });

  it('is orphaned only when unconfirmed and older than the wait, so a reload never resends it', () => {
    expect(orphaned({ id: 'p', text: 'hi', at: 1_000 }, 1_000 + ORPHAN_MS - 1)).toBe(false);
    expect(orphaned({ id: 'p', text: 'hi', at: 1_000 }, 1_000 + ORPHAN_MS + 1)).toBe(true);
    // Accepted by the server: never restored as unsent, even when the view has not shown it yet.
    expect(orphaned({ id: 'p', text: 'hi', at: 1_000, accepted: true }, 1_000 + ORPHAN_MS + 1)).toBe(false);
  });
});

describe('words kept on this device', () => {
  beforeEach(() => window.localStorage.clear());

  it('round-trips the sending list for one Tic only', () => {
    writeSending('tic_1', [{ id: 'pending-1', text: 'hi', at: 5 }]);
    expect(readSending('tic_1')).toEqual([{ id: 'pending-1', text: 'hi', at: 5 }]);
    expect(readSending('tic_2')).toEqual([]);
  });

  it('reads nothing from a damaged entry', () => {
    window.localStorage.setItem('tic-sending:tic_1', '{not json');
    expect(readSending('tic_1')).toEqual([]);
  });
});
