import { describe, expect, it } from 'vitest';
import { composeBedBytes, cutsOf, needsRecompose } from '../bedPlan';
import { musicTimeAt } from '../../../components/costudio/player/sound';

/** The length of a 16-bit stereo 48 kHz WAV, read from its header. */
function wavSeconds(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dataBytes = view.getUint32(40, true);
  return dataBytes / (48000 * 2 * 2);
}

describe('the preview music for a film', () => {
  it('asks for the bed again when the stored bed is not the film length (a 300 s film, a 240 s stored bed)', () => {
    expect(needsRecompose({ mood: 'warm', seed: 7, seconds: 240 }, 300)).toBe(true);
    expect(needsRecompose({ mood: 'warm', seed: 7, seconds: 300 }, 300)).toBe(false);
  });

  it('plays a 300 s film past 240 s from the film-length bed, not from a loop of the stored one', async () => {
    const bytes = await composeBedBytes({ mood: 'warm', seed: 7, seconds: 300, cuts: cutsOf({ shots: [{ seconds: 150 }, { seconds: 150 }] as never }) });
    const duration = wavSeconds(bytes);
    expect(duration).toBeCloseTo(300, 0);
    expect(musicTimeAt(250, duration)).toBeCloseTo(250, 0);
    // The fault: the stored 240 s bed loops, so the preview was at 10 s while the export was at 250 s.
    expect(musicTimeAt(250, 240)).toBe(10);
  }, 120_000);
});
