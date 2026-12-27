import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import type { ProviderSession } from '@/lib/agent/providers';
import { loadReviewCases } from './cases';
import { formatComparison, formatRun, runReviewEval } from './runEval';
import { replayAsk } from './recordings';

const USAGE = 'Usage: review-eval <cases-folder> --replay <recordings.json> [--rule <rule.txt>]';

/**
 * The command behind `npm run eval:review`. It answers from recorded reviewer calls only, so it never needs a model
 * or a key. Exit codes: 0 ran, 1 a case or a recording was wrong, 2 the arguments were.
 */
export async function runReviewEvalCli(argv: string[]): Promise<{ code: number; output: string }> {
  const [casesDir, ...flags] = argv;
  const replay = flagValue(flags, '--replay');
  const rulePath = flagValue(flags, '--rule');
  if (!casesDir || !replay) return { code: 2, output: USAGE };
  if (!existsSync(replay)) return { code: 2, output: `No recordings file at ${replay}.\n${USAGE}` };
  try {
    const cases = await loadReviewCases(casesDir);
    if (!cases.length) return { code: 1, output: `No cases in ${casesDir}.` };
    const rule = rulePath ? (await readFile(rulePath, 'utf8')).trim() : undefined;
    // Replayed answers need no model, so the session is never used.
    const session = { id: 'recorded', model: 'recorded' } as unknown as ProviderSession;
    const ask = replayAsk(replay);
    const before = await runReviewEval({ cases, session, ask });
    const parts = [formatRun('before (no rule)', before)];
    if (rule) {
      const after = await runReviewEval({ cases, session, ask, rule });
      parts.push(formatRun('after (with the rule)', after), formatComparison(before, after));
    } else {
      parts.push('No rule given, so only the run without one was made.');
    }
    return { code: 0, output: parts.join('\n\n') };
  } catch (error) {
    return { code: 1, output: error instanceof Error ? error.message : String(error) };
  }
}

function flagValue(flags: string[], name: string): string | undefined {
  const at = flags.indexOf(name);
  return at === -1 ? undefined : flags[at + 1];
}
