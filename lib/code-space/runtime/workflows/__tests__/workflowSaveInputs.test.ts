// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { planWorkflowFlow } from '../workflowChat';
import { resolveWorkflows, saveWorkflowFile } from '../workflowFiles';
import { applyFileInputs, fileInputsFor, previewFromRun, workflowTextFromPreview, type PreviewStep } from '../workflowSavePreview';
import { parseWorkflow } from '../workflowFormat';
import type { StoredEventLike } from '../workflowFromRun';

// File names in a finished run's requests become inputs with plain names. The person can rename or fix them before saving,
// and the saved /name then runs with another file, given as name=value.

const steps: PreviewStep[] = [
  { id: 'explore', does: 'Find where tokens are issued in src/auth.ts.', mode: 'read', files: [] },
  { id: 'change', does: 'Add the expiry check to src/auth.ts and keep src/auth.test.ts green.', mode: 'write', files: ['src/auth.ts'] },
];

describe('file names become inputs', () => {
  it('finds each file name once, names it from the file, and ignores web addresses and version numbers', () => {
    const inputs = fileInputsFor([
      ...steps,
      { id: 'notes', does: 'Read https://example.com/docs/readme.md and version 1.2 of the guide, then note 2.5 seconds.', mode: 'read', files: [] },
      { id: 'more', does: 'Also look at src/Billing-Rules.v2.ts.', mode: 'read', files: [] },
    ]);
    expect(inputs).toEqual([
      { name: 'auth', example: 'src/auth.ts' },
      { name: 'auth_test', example: 'src/auth.test.ts' },
      { name: 'billing_rules_v2', example: 'src/Billing-Rules.v2.ts' },
    ]);
  });

  it('a preview from a finished run carries its file names as suggested inputs', () => {
    const events: StoredEventLike[] = [
      { type: 'subagent.started', payload: { role: 'Explorer', task: 'Find where tokens are issued in src/auth.ts.', readOnly: true, helperId: 'h1' }, createdAt: 1 },
      { type: 'subagent.completed', payload: { role: 'Explorer', success: true, state: 'done', helperId: 'h1' }, createdAt: 2 },
    ];
    expect(previewFromRun(events, 'wf-run-1')).toMatchObject({ inputs: [{ name: 'auth', example: 'src/auth.ts' }] });
  });

  it('applying the inputs puts placeholders in the words and leaves the file list to the input', () => {
    const inputs = fileInputsFor(steps);
    const applied = applyFileInputs(steps, inputs);
    expect(applied[0]!.does).toBe('Find where tokens are issued in {{input.auth}}.');
    expect(applied[1]!.does).toBe('Add the expiry check to {{input.auth}} and keep {{input.auth_test}} green.');
    expect(applied[1]!.files).toEqual([]);
  });

  it('the saved file declares the inputs, and runs with another file when it is named', async () => {
    const project = await mkdtemp(path.join(os.tmpdir(), 'codoptic-save-inputs-project-'));
    const userRoot = await mkdtemp(path.join(os.tmpdir(), 'codoptic-save-inputs-user-'));
    try {
      const inputs = fileInputsFor(steps);
      const built = workflowTextFromPreview({ name: 'expiry-check', description: 'Adds an expiry check.', steps: applyFileInputs(steps, inputs), inputs });
      expect(built.problems).toEqual([]);
      expect(built.text).toContain('inputs: auth, auth_test');
      expect(parseWorkflow(built.text)).toMatchObject({ ok: true, workflow: { inputs: [{ name: 'auth', required: true }, { name: 'auth_test', required: true }] } });
      expect((await saveWorkflowFile(project, 'expiry-check', built.text)).ok).toBe(true);
      const plan = await planWorkflowFlow({ typed: '/expiry-check auth=src/billing.ts auth_test=src/billing.test.ts', previousAssistant: '', projectRoot: project, projectTrusted: true, userRoot });
      expect(plan).toMatchObject({ kind: 'run', call: { inputs: { auth: 'src/billing.ts', auth_test: 'src/billing.test.ts' } } });
      expect((await resolveWorkflows({ projectRoot: project, projectTrusted: true, userRoot })).workflows.map((item) => item.name)).toContain('expiry-check');
    } finally {
      await rm(project, { recursive: true, force: true });
      await rm(userRoot, { recursive: true, force: true });
    }
  });

  it('an input name that is not usable is refused before a file is written', () => {
    const built = workflowTextFromPreview({ name: 'x-check', description: 'd', steps, inputs: [{ name: 'Auth File', example: 'src/auth.ts' }] });
    expect(built.problems).toEqual(expect.arrayContaining([expect.stringContaining('input "Auth File"')]));
  });
});
