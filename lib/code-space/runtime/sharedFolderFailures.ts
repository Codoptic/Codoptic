/**
 * Which failing tests in a check's output belong to files another live helper owns. Helpers that share a folder run the same check,
 * so a test file that another helper is still writing fails in this helper's run too. That failure is named as the other helper's
 * and is not counted against this one.
 *
 * It is excused only when the runner's own count of failures is all accounted for: each one is placed in a file, and another live helper
 * holds every one of those files. A runner prints most failures by the test's name alone, so the files that happen to be named are never
 * enough: this helper's own failure would be hidden behind the other's. Output that is cut, or from a runner not read here, excuses nothing.
 */

/** A file another live helper holds in this folder, and who holds it (the label the waiting helpers are shown). */
export interface ForeignClaim {
  file: string;
  label: string;
}

const all = (output: string, pattern: RegExp): string[] => [...output.matchAll(pattern)].map((match) => match[1]!);
const total = (output: string, pattern: RegExp): number => all(output, pattern).reduce((sum, count) => sum + Number(count), 0);

/** One runner's failures: how many its summary counts, and the file of each one it places. */
const RUNNERS: ReadonlyArray<(output: string) => { counted: number; files: string[] }> = [
  // node --test: "test at a.test.mjs:2:1" for each failed test, after "failing tests:".
  (output) => ({ counted: total(output, /^\s*ℹ fail (\d+)\s*$/gm), files: all(output, /^\s*test at (.+?):\d+:\d+\s*$/gm) }),
  // node --test, TAP.
  (output) => ({ counted: total(output, /^\s*# fail (\d+)\s*$/gm), files: all(output, /^\s*location: '(.+?):\d+:\d+'\s*$/gm) }),
  // vitest and jest count files, and name each failed file on its FAIL lines.
  (output) => ({ counted: total(output, /^\s*Test (?:Files|Suites:)\s+(\d+) failed\b/gm), files: [...new Set(all(output, /^\s*FAIL\s+(?:\|[^|]+\|\s+)?(\S+)/gm))] }),
  // pytest: one FAILED or ERROR line for each, and a last line with the counts.
  (output) => ({ counted: total(output, /^=+ (?:.*?, )?(\d+) failed\b/gm) + total(output, /^=+ .*?\b(\d+) errors?\b/gm), files: all(output, /^(?:FAILED|ERROR) ([^\s:]+)/gm) }),
];

function sameFile(printed: string, claimed: string, root: string): boolean {
  const path = printed.replace(/\\/g, '/').replace(/^file:\/\//, '').replace(/^\.\//, '');
  const claim = claimed.replace(/\\/g, '/').replace(/^\.\//, '');
  return path === claim || path.endsWith(`${root.replace(/\/+$/, '')}/${claim}`);
}

/**
 * The claims that own the failing files of `output`, or undefined when the failure is not excused. `claims` are the files other
 * live helpers hold in `root`; an empty list excuses nothing.
 */
export function failuresOwnedElsewhere(output: string, claims: readonly ForeignClaim[], root: string): ForeignClaim[] | undefined {
  if (!claims.length || !output) return undefined;
  const plain = output.replace(/\u001b\[[0-9;]*m/g, '');
  const seen = RUNNERS.map((read) => read(plain)).filter((runner) => runner.counted > 0);
  if (!seen.length || seen.some((runner) => runner.files.length < runner.counted)) return undefined;
  const owners: ForeignClaim[] = [];
  for (const file of seen.flatMap((runner) => runner.files)) {
    const owner = claims.find((claim) => sameFile(file, claim.file, root));
    if (!owner) return undefined;
    if (!owners.includes(owner)) owners.push(owner);
  }
  return owners;
}
