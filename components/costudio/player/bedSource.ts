/**
 * The music the editor plays for a film: the same bed the export mixes (lib/costudio/bed.ts bedFileFor). A composed bed that is not
 * the film's length is made again here, in the browser, from the same mood, seed and chord changes, so the preview's music runs for
 * the whole film and does not loop a shorter stored bed. An uploaded file, or a bed that already fits, is played as stored.
 */
import { useEffect, useState } from 'react';
import { composeBedBytes, cutsOf, needsRecompose } from '@/lib/costudio/bedPlan';
import type { Project } from '@/lib/costudio/types';

export function useBedSource(project: Pick<Project, 'music' | 'shots'>, total: number, stored: string | null): string | null {
  const made = project.music.made ?? null;
  // A bed that does not fit the film is not played from the stored file, even for the first moment.
  const [src, setSrc] = useState<string | null>(() => (made && needsRecompose(made, total) ? null : stored));
  const cuts = cutsOf(project);
  const cutsKey = cuts.join(',');

  useEffect(() => {
    if (!made || !needsRecompose(made, total)) {
      setSrc(stored);
      return;
    }
    let cancelled = false;
    let url: string | null = null;
    const seconds = Math.round(total * 1000) / 1000;
    composeBedBytes({ mood: made.mood, seed: made.seed, seconds, cuts })
      .then((bytes) => {
        if (cancelled) return;
        url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'audio/wav' }));
        setSrc(url);
      })
      .catch(() => {
        if (!cancelled) setSrc(stored);
      });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
    // The cut points are part of the bed: their key stands for the list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [made?.mood, made?.seed, made?.seconds, total, stored, cutsKey]);

  return src;
}
