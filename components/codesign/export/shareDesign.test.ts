import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shareDesign } from './shareDesign';
import * as exportClient from './exportClient';

beforeEach(() => {
  vi.spyOn(exportClient, 'requestExport').mockResolvedValue({ ok: true, blob: new Blob(['%PDF'], { type: 'application/pdf' }), filename: 'Coffee pitch.pdf', notes: [] });
});
afterEach(() => vi.restoreAllMocks());

describe('share a design', () => {
  it('offers the PDF to the share sheet when the browser can take files', async () => {
    const share = vi.fn(async (_data: ShareData) => undefined);
    const outcome = await shareDesign('abc', 'Coffee pitch', { share, canShare: () => true });
    expect(outcome.status).toBe('shared');
    const data = share.mock.calls[0]![0];
    expect(data.files![0]!.name).toBe('Coffee pitch.pdf');
    expect(data.files![0]!.type).toBe('application/pdf');
  });

  it('says it is unsupported when there is no share sheet, and sends nothing', async () => {
    expect((await shareDesign('abc', 'x', {})).status).toBe('unsupported');
    expect(exportClient.requestExport).not.toHaveBeenCalled();
  });

  it('treats closing the share sheet as cancelled, not as a failure', async () => {
    const share = vi.fn(async () => { throw new DOMException('closed', 'AbortError'); });
    expect((await shareDesign('abc', 'x', { share, canShare: () => true })).status).toBe('cancelled');
  });

  it('reports a failed share in plain words', async () => {
    const share = vi.fn(async () => { throw new Error('nope'); });
    const outcome = await shareDesign('abc', 'x', { share, canShare: () => true });
    expect(outcome).toEqual({ status: 'failed', message: 'The design could not be shared. Export it instead.' });
  });
});
