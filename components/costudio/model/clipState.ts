import type { Job, Shot, Take } from '@/lib/costudio/types';
import { chosenStill } from './shotState';
import type { ClipSetupView } from '@/lib/costudio/clips/view';

/** What the clip button of one shot says and does now, worked out from the shot, its jobs and the Mac's set-up. */
export type ClipStatus =
  | { kind: 'making'; says: string; progress: number | null; job: string }
  | { kind: 'cannot'; says: string }
  | { kind: 'noStill' }
  | { kind: 'settingUp'; says: string }
  | { kind: 'notSetUp' }
  | { kind: 'ready' }
  | { kind: 'loading' };

/**
 * The shot's clip status. A clip being made wins, so the person sees what is happening now. Then the Mac's set-up: a Mac that
 * cannot make clips says why; a shot with no still asks for a picture first; otherwise the set-up state decides.
 */
export function clipStatus(shot: Shot, jobs: Job[], view: ClipSetupView | null): ClipStatus {
  const job = jobs.find((j) => j.kind === 'clip' && j.shot === shot.id && (j.state === 'running' || j.state === 'waiting'));
  if (job) return { kind: 'making', says: job.says, progress: job.progress, job: job.id };
  if (!view) return { kind: 'loading' };
  if (view.state === 'cannot') return { kind: 'cannot', says: view.why ?? 'This Mac cannot make clips.' };
  if (!chosenStill(shot)) return { kind: 'noStill' };
  if (view.state === 'settingUp') return { kind: 'settingUp', says: view.says ?? (view.step ? `Setting up: ${view.step}` : 'Setting up…') };
  if (view.state === 'notSetUp') return { kind: 'notSetUp' };
  return { kind: 'ready' };
}

/** The last clip job of one shot, if it failed: its plain reason is shown, until a later clip of the shot is made. */
export function failedClip(shot: Shot, jobs: Job[]): Job | undefined {
  const mine = jobs.filter((j) => j.kind === 'clip' && j.shot === shot.id).sort((a, b) => (b.endedAt ?? b.at) - (a.endedAt ?? a.at));
  const last = mine[0];
  return last && last.state === 'failed' ? last : undefined;
}

/** The words a clip is made from: the picture and what happens in it. A take keeps these, so a change shows as older. */
export function clipWords(shot: Pick<Shot, 'picture' | 'action'>): string {
  return `${shot.picture}\n${shot.action}`;
}

/** A clip is older than its picture when its words changed, or when a newer still was chosen after it was made. */
export function clipIsOlder(take: Take, shot: Shot): boolean {
  if (take.prompt !== clipWords(shot)) return true;
  const still = chosenStill(shot);
  return !!still && still.at > take.at;
}
