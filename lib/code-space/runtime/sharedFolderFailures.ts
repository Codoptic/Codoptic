/**
 * Which failing tests in a check's output belong to files another live helper owns. Helpers that share a folder run the same check,
 * so a test file that another helper is still writing fails in this helper's run too. That failure is named as the other helper's
 * and is not counted against this one. It is excused only when every failing file the output names is claimed by another live
 * helper: a failure in a file this helper owns, in an unowned file, or with no file named at all is never excused.
 */

/** A file another live helper holds in this folder, and who holds it (the label the waiting helpers are shown). */
export interface ForeignClaim {
  file: string;
  label: string;
}

/** A line that reports a failing test: a FAIL or "not ok" line, or a cross mark. Summary lines name no file, so they are skipped. */
const FAILURE_LINE = /\bFAIL(?:ED)?\b|\bnot ok\b|✖|✗|×/;
/** A path to a source or test file, as a test runner prints it. */
const FILE_PATH = /(?:[\w@.-]+\/)*[\w@.-]+\.(?:m?[jt]sx?|cjs|py|rb|go|rs)\b/g;

function normal(file: string): string {
  return file.replace(/\\/g, '/').replace(/^\.\//, '');
}

function sameFile(printed: string, claimed: string): boolean {
  const a = normal(printed);
  const b = normal(claimed);
  return a === b || a.endsWith(`/${b}`);
}

/**
 * The claims that own the failing files of `output`, or undefined when the failure is not excused. `claims` are the files other
 * live helpers hold in this folder; an empty list excuses nothing.
 */
export function failuresOwnedElsewhere(output: string, claims: readonly ForeignClaim[]): ForeignClaim[] | undefined {
  if (!claims.length || !output) return undefined;
  const failing = output.split('\n').filter((line) => FAILURE_LINE.test(line));
  const printed = [...new Set(failing.flatMap((line) => line.match(FILE_PATH) ?? []))];
  if (!printed.length) return undefined;
  const owners: ForeignClaim[] = [];
  for (const path of printed) {
    const owner = claims.find((claim) => sameFile(path, claim.file));
    if (!owner) return undefined;
    if (!owners.includes(owner)) owners.push(owner);
  }
  return owners;
}
