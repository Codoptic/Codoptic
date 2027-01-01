import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { redactSecretText } from '../../security/secrets';
import { writeFileAtomic } from '../runtime/atomicWrite';
import { withFileLock } from '../runtime/fileLock';
import { checkProblem, MAX_CHECKS, type EvalCheck } from './checks';

/**
 * Saved examples for one Code Space agent or skill, kept in the project at `.codoptic/evals/<folder>/`, one file per case.
 * Each file is written under the item's lock and atomically, with mode 0600. A case is refused when the item already has 200,
 * when the case is over 64 KB, or when the same input was saved before.
 */
export const EVAL_CASE_LIMIT = 200;
export const EVAL_CASE_BYTES = 64 * 1024;
export const EVAL_DIR = '.codoptic/evals';

const ITEM = /^(agent|skill):([a-z0-9][a-z0-9_-]{0,63})$/;

export interface EvalCase {
  /** A hash of the input: the same input cannot be saved twice. */
  id: string;
  item: string;
  input: string;
  /** What the answer should do. For a saved run it starts as the run's own answer, for the person to correct. */
  expected: string;
  /** The answer the run gave when it was saved. */
  answer?: string;
  checks: EvalCheck[];
  savedAt: number;
  runId?: string;
  expectedFromRun: boolean;
}

export interface CaseDraft {
  input: string;
  expected: string;
  answer?: string;
  checks?: EvalCheck[];
  runId?: string;
  expectedFromRun?: boolean;
}

export type SaveResult = { ok: true; id: string } | { ok: false; reason: string };

export function itemFolder(item: string): string | null {
  const match = ITEM.exec(item);
  return match ? `${match[1]}-${match[2]}` : null;
}

export function caseDir(projectRoot: string, item: string): string | null {
  const folder = itemFolder(item);
  return folder ? path.join(projectRoot, EVAL_DIR, folder) : null;
}

export const caseIdOf = (input: string): string => createHash('sha256').update(input.trim(), 'utf8').digest('hex').slice(0, 20);

export async function saveCase(projectRoot: string, item: string, draft: CaseDraft, now = Date.now()): Promise<SaveResult> {
  const dir = caseDir(projectRoot, item);
  if (!dir) return { ok: false, reason: 'That item has no valid name.' };
  const input = redactSecretText(draft.input.trim());
  if (!input) return { ok: false, reason: 'The case has no input.' };
  const checks = draft.checks ?? [];
  if (checks.length > MAX_CHECKS) return { ok: false, reason: `A case can have at most ${MAX_CHECKS} checks.` };
  for (const check of checks) {
    const problem = checkProblem(check);
    if (problem) return { ok: false, reason: problem };
  }
  const id = caseIdOf(input);
  const record: EvalCase = {
    id,
    item,
    input,
    expected: redactSecretText(draft.expected.trim()),
    ...(draft.answer !== undefined ? { answer: redactSecretText(draft.answer) } : {}),
    checks,
    savedAt: now,
    ...(draft.runId ? { runId: draft.runId } : {}),
    expectedFromRun: draft.expectedFromRun === true,
  };
  const body = JSON.stringify(record);
  if (Buffer.byteLength(body, 'utf8') > EVAL_CASE_BYTES) return { ok: false, reason: 'This case is over 64 KB, so it was not saved. Shorten the input or the answer.' };
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  return withFileLock(path.join(dir, 'cases'), async () => {
    const existing = (await fs.readdir(dir)).filter((name) => name.endsWith('.json'));
    if (existing.includes(`${id}.json`)) return { ok: false, reason: 'This input is already saved as an example.' };
    if (existing.length >= EVAL_CASE_LIMIT) return { ok: false, reason: `This agent or skill already has ${EVAL_CASE_LIMIT} examples. Remove some before saving more.` };
    await writeFileAtomic(path.join(dir, `${id}.json`), body, 0o600);
    return { ok: true, id };
  });
}

/** Reads the item's cases from disk. A file that does not parse is counted as skipped, never shown as a case. */
export async function listCases(projectRoot: string, item: string): Promise<{ cases: EvalCase[]; skipped: number }> {
  const dir = caseDir(projectRoot, item);
  if (!dir) return { cases: [], skipped: 0 };
  const names = await fs.readdir(dir).catch(() => [] as string[]);
  const cases: EvalCase[] = [];
  let skipped = 0;
  for (const name of names.filter((entry) => entry.endsWith('.json'))) {
    try {
      const parsed = JSON.parse(await fs.readFile(path.join(dir, name), 'utf8')) as EvalCase;
      if (typeof parsed.input === 'string' && typeof parsed.expected === 'string' && Array.isArray(parsed.checks) && parsed.item === item) cases.push(parsed);
      else skipped += 1;
    } catch {
      skipped += 1;
    }
  }
  return { cases: cases.sort((a, b) => a.savedAt - b.savedAt || a.id.localeCompare(b.id)), skipped };
}

/**
 * C13: an edit changes what an example says, or its checks. The file keeps its name (the id is the hash of the first input), so a
 * saved example does not move when its input is corrected.
 */
export const CASE_ID = /^[a-f0-9]{20}$/;

export async function updateCase(
  projectRoot: string,
  item: string,
  id: string,
  patch: { input?: string; expected?: string; checks?: EvalCheck[] },
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const dir = caseDir(projectRoot, item);
  if (!dir || !CASE_ID.test(id)) return { ok: false, reason: 'That example was not found.' };
  const file = path.join(dir, `${id}.json`);
  return withFileLock(path.join(dir, 'cases'), async () => {
    let current: EvalCase;
    try {
      current = JSON.parse(await fs.readFile(file, 'utf8')) as EvalCase;
    } catch {
      return { ok: false as const, reason: 'That example was not found.' };
    }
    const input = patch.input !== undefined ? redactSecretText(patch.input.trim()) : current.input;
    if (!input) return { ok: false as const, reason: 'The example has no input.' };
    const checks = patch.checks ?? current.checks;
    if (checks.length > MAX_CHECKS) return { ok: false as const, reason: `An example can have at most ${MAX_CHECKS} checks.` };
    for (const check of checks) {
      const problem = checkProblem(check);
      if (problem) return { ok: false as const, reason: problem };
    }
    const next: EvalCase = {
      ...current,
      input,
      expected: patch.expected !== undefined ? redactSecretText(patch.expected.trim()) : current.expected,
      checks,
      expectedFromRun: patch.expected !== undefined ? false : current.expectedFromRun,
    };
    const body = JSON.stringify(next);
    if (Buffer.byteLength(body, 'utf8') > EVAL_CASE_BYTES) return { ok: false as const, reason: 'This example is over 64 KB, so it was not saved.' };
    await writeFileAtomic(file, body, 0o600);
    return { ok: true as const };
  });
}

export async function deleteCase(projectRoot: string, item: string, id: string): Promise<boolean> {
  const dir = caseDir(projectRoot, item);
  if (!dir || !CASE_ID.test(id)) return false;
  return withFileLock(path.join(dir, 'cases'), async () => {
    try {
      await fs.unlink(path.join(dir, `${id}.json`));
      return true;
    } catch {
      return false;
    }
  });
}
