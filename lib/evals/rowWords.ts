/**
 * The word a person reads beside one example's result. A row whose pass rate moved but is not proven still says which way it
 * moved, so "same or unclear" never hides a change of 0 of 3 to 3 of 3. Shared by Tic's reply and the Code Space screen.
 */
import type { ExampleVerdict } from './verdict';

export function rowWord(row: Pick<ExampleVerdict, 'status' | 'baselinePass' | 'baselineRuns' | 'candidatePass' | 'candidateRuns'>): string {
  if (row.status === 'better') return 'better';
  if (row.status === 'worse') return 'worse';
  if (row.status === 'not enough runs') return 'not enough runs';
  if (!row.baselineRuns || !row.candidateRuns) return 'not enough runs';
  const before = row.baselinePass / row.baselineRuns;
  const now = row.candidatePass / row.candidateRuns;
  if (before === now) return 'same';
  return now > before ? 'up, not proven' : 'down, not proven';
}
