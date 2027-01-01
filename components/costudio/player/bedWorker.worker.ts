/**
 * Makes a film's composed music bed off the page's main thread. The bed is the same bytes the export mixes (bedPlan.ts), so the
 * preview and the film hear one bed. A message names the bed with an id and gets the WAV back, once.
 */
import { composeBedBytes } from '@/lib/costudio/bedPlan';
import type { MusicMood } from '@/lib/costudio/types';

interface Request { id: number; mood: MusicMood; seed: number; seconds: number; cuts: number[] }

self.onmessage = (event: MessageEvent<Request>) => {
  const { id, mood, seed, seconds, cuts } = event.data;
  composeBedBytes({ mood, seed, seconds, cuts })
    .then((bytes) => {
      const copy = new Uint8Array(bytes);
      (self as unknown as Worker).postMessage({ id, bytes: copy }, [copy.buffer]);
    })
    .catch((error: unknown) => {
      (self as unknown as Worker).postMessage({ id, error: error instanceof Error ? error.message : 'The bed could not be made.' });
    });
};
