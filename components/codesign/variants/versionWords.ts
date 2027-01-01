/** The short words the versions panel shows. No talk of steps or models: a count, a time, and what a person can press. */
import type { Version, VersionStatus } from '@/lib/codesign/variants/job';

const STATUS_WORD: Record<VersionStatus, string> = {
  waiting: 'Waiting',
  running: 'Making',
  done: 'Ready',
  stopped: 'Stopped',
  failed: 'Did not finish',
  same: 'Nothing was changed',
};

export function statusWord(status: VersionStatus): string {
  return STATUS_WORD[status];
}

/** The time the person is told, from the runs already measured. Without a measured run there is no time to give. */
export function timeWords(measuredMs: number[], count: number): string {
  if (measuredMs.length === 0) return '';
  const average = measuredMs.reduce((a, b) => a + b, 0) / measuredMs.length;
  const minutes = Math.max(1, Math.round((average * count) / 60_000));
  return `, about ${minutes} min`;
}

/** "3 versions, about 4 min, Stop any time". */
export function startWords(count: number, measuredMs: number[]): string {
  return `${count} versions${timeWords(measuredMs, count)}, Stop any time`;
}

/** Which buttons a version shows: Keep once it is ready; Go on once it stopped or did not finish. */
export function versionActions(version: Version, kept: boolean): { keep: boolean; goOn: boolean } {
  return { keep: !kept && version.status === 'done', goOn: !kept && (version.status === 'stopped' || version.status === 'failed') };
}
