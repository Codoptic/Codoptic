import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { ReviewTarget } from '../runtime/codeReview';

/** One past change with the faults it was later found to have. The layout is in CASES.md beside this file. */
const CaseSchema = z.object({
  title: z.string().min(1).max(250),
  tolerance: z.number().int().min(0).max(50).optional(),
  diffs: z.array(z.object({ file: z.string().min(1), diff: z.string() })).min(1),
  faults: z.array(z.object({ file: z.string().min(1), line: z.number().int().positive(), note: z.string().optional() })),
});

export const DEFAULT_TOLERANCE = 2;

export interface ReviewCase {
  id: string;
  title: string;
  /** How many lines a finding may be from a known fault and still count as finding it. */
  tolerance: number;
  diffs: ReviewTarget['diffs'];
  faults: Array<{ file: string; line: number; note?: string }>;
  /** The code as the change left it, when the case has a code folder. Reviewers read from here. */
  root: string;
}

/** Reads every case folder under `dir`, in name order. A case that does not match the layout stops the load and is named. */
export async function loadReviewCases(dir: string): Promise<ReviewCase[]> {
  const names = (await fs.readdir(dir, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  const cases: ReviewCase[] = [];
  for (const name of names) {
    const caseDir = path.join(dir, name);
    const file = path.join(caseDir, 'case.json');
    const raw: unknown = await fs.readFile(file, 'utf8').then((text) => JSON.parse(text), (error: unknown) => {
      throw new Error(`Case ${file} could not be read: ${error instanceof Error ? error.message : String(error)}`);
    });
    const parsed = CaseSchema.safeParse(raw);
    if (!parsed.success) {
      const reasons = parsed.error.issues.map((issue) => `${issue.path.join('.') || 'case'} ${issue.message}`).join('; ');
      throw new Error(`Case ${file} does not match the layout: ${reasons}`);
    }
    const hasCode = await fs.stat(path.join(caseDir, 'code')).then((stat) => stat.isDirectory(), () => false);
    cases.push({
      id: name,
      title: parsed.data.title,
      tolerance: parsed.data.tolerance ?? DEFAULT_TOLERANCE,
      diffs: parsed.data.diffs,
      faults: parsed.data.faults,
      root: hasCode ? path.join(caseDir, 'code') : caseDir,
    });
  }
  return cases;
}
