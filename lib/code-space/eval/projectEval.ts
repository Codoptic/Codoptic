import { existsSync } from 'node:fs';
import path from 'node:path';
import { runReviewEvalCli } from './cli';

const SETUP = 'Put past changes in .codoptic/review-eval/cases and recorded answers in .codoptic/review-eval/recordings.json. A rule.txt beside them is scored against the same cases.';

/** Scores this project's review cases from recorded answers. Makes no model call. */
export async function runProjectReviewEval(root: string): Promise<{ code: number; output: string }> {
  const dir = path.join(root, '.codoptic', 'review-eval');
  const cases = path.join(dir, 'cases');
  const replay = path.join(dir, 'recordings.json');
  const rule = path.join(dir, 'rule.txt');
  if (!existsSync(cases) || !existsSync(replay)) return { code: 2, output: SETUP };
  const argv = [cases, '--replay', replay];
  if (existsSync(rule)) argv.push('--rule', rule);
  return runReviewEvalCli(argv);
}
