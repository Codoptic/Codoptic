// @vitest-environment node
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveWorkflows, saveWorkflowFile } from '../workflowFiles';
import { parseWorkflowCall } from '../workflowCall';
import { previewFromRun, workflowTextFromPreview } from '../workflowSavePreview';
import { parseWorkflow } from '../workflowFormat';
import type { StoredEventLike } from '../workflowFromRun';

// A recorded ordinary run: two helpers finished, one failed and is left out.
const ev = (type: string, payload: Record<string, unknown>, at: number): StoredEventLike => ({ type, payload, createdAt: at });
const recorded: StoredEventLike[] = [
  ev('subagent.started', { role: 'Explorer', task: 'Find where tokens are issued in  src/auth.ts.', readOnly: true, helperId: 'h1' }, 1),
  ev('subagent.started', { role: 'implementer', task: 'Add the expiry check.', readOnly: false, files: ['auth.ts'], helperId: 'h2' }, 2),
  ev('subagent.started', { role: 'implementer', task: 'Never finished.', readOnly: false, helperId: 'h3' }, 3),
  ev('subagent.completed', { role: 'Explorer', success: true, state: 'done', helperId: 'h1' }, 4),
  ev('subagent.completed', { role: 'implementer', success: true, state: 'done', helperId: 'h2' }, 5),
  ev('subagent.completed', { role: 'implementer', success: false, state: 'failed', helperId: 'h3' }, 6),
];

let project: string;
let userRoot: string;
beforeEach(async () => {
  project = await mkdtemp(path.join(os.tmpdir(), 'codoptic-preview-'));
  userRoot = await mkdtemp(path.join(os.tmpdir(), 'codoptic-preview-user-'));
});
afterEach(async () => {
  await rm(project, { recursive: true, force: true });
  await rm(userRoot, { recursive: true, force: true });
});

describe('the save preview of an ordinary run', () => {
  it('lists the finished helpers as steps in plain words, with a suggested name', () => {
    const preview = previewFromRun(recorded, 'run:1:abc');
    expect(preview.steps.map((step) => [step.id, step.mode, step.files])).toEqual([
      ['explorer', 'read', []],
      ['implementer', 'write', ['auth.ts']],
    ]);
    expect(preview.steps[0]!.does).toBe('Find where tokens are issued in src/auth.ts.');
    expect(preview.suggestedName).toMatch(/^run-[0-9a-f]{6}$/);
  });

  it('builds the file from the names and order the person chose, and it parses', () => {
    const preview = previewFromRun(recorded, 'run:1:abc');
    // The person renames the first step and puts the write step first.
    const reordered = [{ ...preview.steps[1]!, id: 'change-expiry' }, { ...preview.steps[0]!, id: 'find-tokens' }];
    const built = workflowTextFromPreview({ name: 'expiry-check', description: 'Adds the expiry check.', steps: reordered });
    expect(built.problems).toEqual([]);
    const parsed = parseWorkflow(built.text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.workflow.steps.map((step) => [step.id, step.needs, step.mode])).toEqual([
      ['change-expiry', [], 'write'],
      ['find-tokens', ['change-expiry'], 'read'],
    ]);
  });

  it('refuses a name or a step name that cannot run, and says why', () => {
    const preview = previewFromRun(recorded, 'run:1:abc');
    const bad = workflowTextFromPreview({ name: 'Expiry Check', description: 'x', steps: [{ ...preview.steps[0]!, id: 'Find tokens' }, { ...preview.steps[0]!, id: 'Find tokens' }] });
    expect(bad.problems.some((problem) => problem.includes('lowercase letters'))).toBe(true);
    expect(bad.problems.some((problem) => problem.includes('"Find tokens" is used twice') || problem.includes('must start with a letter'))).toBe(true);
  });

  it('saved under the name given, /name finds it in the project', async () => {
    const preview = previewFromRun(recorded, 'run:1:abc');
    const built = workflowTextFromPreview({ name: 'expiry-check', description: 'Adds the expiry check.', steps: preview.steps });
    expect(built.problems).toEqual([]);
    const saved = await saveWorkflowFile(project, 'expiry-check', built.text);
    expect(saved.ok).toBe(true);
    expect(await readFile(path.join(project, '.codoptic', 'workflows', 'expiry-check.md'), 'utf8')).toContain('## explorer');

    const { workflows } = await resolveWorkflows({ projectRoot: project, projectTrusted: true, userRoot });
    const call = parseWorkflowCall('/expiry-check', workflows);
    expect(call && call.kind === 'run' ? call.workflow.name : call?.kind).toBe('expiry-check');
  });
});
