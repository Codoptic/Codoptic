import { describe, expect, it } from 'vitest';
import { beginWrite, ToolDeadlineError, withToolDeadline } from '../toolDeadline';

// Long-horizon audit, group C (F8): a tool's declared timeout is enforced at dispatch, and a tool that waits on the
// user or runs its own limit is not cut short.

describe('declared tool timeouts are enforced at dispatch (audit F8)', () => {
  it('returns the work when it finishes in time', async () => {
    expect(await withToolDeadline('read_file', () => Promise.resolve('ok'), 1000)).toBe('ok');
  });

  it('stops a tool that overruns its declared timeout, with a message the model can act on', async () => {
    const slow = new Promise<string>((resolve) => setTimeout(() => resolve('late'), 500));
    const error = await withToolDeadline('read_file', () => slow, 30).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ToolDeadlineError);
    expect((error as Error).message).toMatch(/read_file did not finish within/);
  });

  it('does not apply the deadline to a tool that waits on the user', async () => {
    const waiting = new Promise<string>((resolve) => setTimeout(() => resolve('answered'), 80));
    expect(await withToolDeadline('ask_clarifying_questions', () => waiting, 10)).toBe('answered');
  });

  it('applies no deadline when none is declared', async () => {
    const slow = new Promise<string>((resolve) => setTimeout(() => resolve('done'), 40));
    expect(await withToolDeadline('read_file', () => slow, undefined)).toBe('done');
  });
});

const wait = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

describe('an edit that passes its limit (platform audit)', () => {
  it('is never written afterwards when it had not started writing', async () => {
    let written = false;
    let refused: unknown;
    const error = await withToolDeadline('edit_file', async () => {
      await wait(60);
      try { beginWrite(); written = true; } catch (caught) { refused = caught; }
    }, 20).catch((caught: unknown) => caught);
    expect((error as ToolDeadlineError).outcome).toBe('not_written');
    await wait(80);
    expect(written).toBe(false);
    expect(refused).toBeInstanceOf(Error);
  });

  it('reports what really happened when writing had begun', async () => {
    expect(await withToolDeadline('edit_file', async () => { beginWrite(); await wait(60); return 'edited'; }, 20)).toBe('edited');
  });

  it('says to read the files when a write that began never reports back', async () => {
    const error = await withToolDeadline('edit_file', async () => { beginWrite(); await wait(200); }, 10, 20).catch((caught: unknown) => caught);
    expect((error as Error).message).toMatch(/Read the files/);
  });

  it('puts no limit on a write made outside a tool call', () => expect(() => beginWrite()).not.toThrow());
});
