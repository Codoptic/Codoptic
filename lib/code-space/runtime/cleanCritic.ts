export function buildCleanCriticPrompt(input: {
  diff: string;
  acceptance: string[];
  tests: string[];
}): string {
  return [
    'You are a clean-context critic. You do not inherit the writer transcript.',
    'Review only the diff, acceptance criteria, and test results.',
    'Report concrete bugs, missing acceptance, and would-not-merge risks.',
    'Finish with exactly one last line: "VERDICT: PASS" or "VERDICT: CONCERNS - <the single most important problem, one sentence>".',
    '',
    'Acceptance:',
    ...(input.acceptance.length ? input.acceptance.map((item) => `- ${item}`) : ['- none']),
    '',
    'Tests:',
    ...(input.tests.length ? input.tests.map((item) => `- ${item}`) : ['- none']),
    '',
    'Diff:',
    input.diff.slice(0, 24_000) || '(empty)',
  ].join('\n');
}

export type CriticVerdict = { status: 'pass' } | { status: 'concerns'; concern: string } | { status: 'unknown' };

/** Read the critic's closing VERDICT line. Anything else (no line, a tool-only run, a failed subagent) is 'unknown', never a pass. */
export function parseCriticVerdict(summary: string | undefined): CriticVerdict {
  const lines = (summary ?? '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const match = lines[index]!.match(/^\**VERDICT:\s*(PASS|CONCERNS)\b\**\s*(?:[-:\u2013\u2014]\s*(.*))?$/i);
    if (!match) continue;
    if (match[1]!.toUpperCase() === 'PASS') return { status: 'pass' };
    return { status: 'concerns', concern: (match[2] ?? '').trim().slice(0, 300) || 'The reviewer raised concerns without detail.' };
  }
  return { status: 'unknown' };
}
