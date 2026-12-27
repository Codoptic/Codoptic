// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildPlanRevisionDirective,
  checkPlanVersionCurrent,
  isSafePlanPath,
  readPlanVersions,
  readRevisionThread,
  recordPlanVersion,
  saveRevisionThread,
  type PlanVersion,
} from '@/lib/code-space/runtime/planVersions';
import { describePlanChanges, diffPlanMarkdown, planSteps } from '@/lib/code-space/planVersionText';
import type { ChatMessage } from '@/lib/agent/providers';

let root = '';
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'plan-versions-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const version = (filePath: string, extra: Partial<PlanVersion> = {}): PlanVersion => ({ filePath, createdAt: 1, ...extra });

describe('isSafePlanPath', () => {
  it('accepts a markdown file inside the plan folder', () => {
    expect(isSafePlanPath('.agent/plans/session-abc123.md')).toBe(true);
  });

  it('refuses paths outside the plan folder, traversal, absolute paths and other extensions', () => {
    expect(isSafePlanPath('src/app.md')).toBe(false);
    expect(isSafePlanPath('.agent/plans/../../secret.md')).toBe(false);
    expect(isSafePlanPath('/etc/passwd.md')).toBe(false);
    expect(isSafePlanPath('.agent/plans/notes.txt')).toBe(false);
    expect(isSafePlanPath('')).toBe(false);
  });
});

describe('plan version list', () => {
  it('records each version once, in order, and reads them back', async () => {
    await recordPlanVersion(root, 's1', version('.agent/plans/a.md', { task: 'build it' }));
    await recordPlanVersion(root, 's1', version('.agent/plans/b.md', { parentFilePath: '.agent/plans/a.md', comments: 'cut scope' }));
    // The same file name again (identical content) must not add a second entry.
    await recordPlanVersion(root, 's1', version('.agent/plans/b.md', { parentFilePath: '.agent/plans/a.md' }));
    const versions = await readPlanVersions(root, 's1');
    expect(versions.map((item) => item.filePath)).toEqual(['.agent/plans/a.md', '.agent/plans/b.md']);
    expect(versions[1]?.comments).toBe('cut scope');
  });

  it('keeps versions of different sessions apart', async () => {
    await recordPlanVersion(root, 's1', version('.agent/plans/a.md'));
    expect(await readPlanVersions(root, 's2')).toEqual([]);
  });

  it('lets a plan the list does not know be built (plans from before versions existed)', async () => {
    expect(await checkPlanVersionCurrent(root, 's1', '.agent/plans/old.md')).toEqual({ ok: true });
  });

  it('allows the latest version and refuses an older one, naming the latest', async () => {
    await recordPlanVersion(root, 's1', version('.agent/plans/a.md'));
    await recordPlanVersion(root, 's1', version('.agent/plans/b.md', { parentFilePath: '.agent/plans/a.md' }));
    expect(await checkPlanVersionCurrent(root, 's1', '.agent/plans/b.md')).toEqual({ ok: true });
    expect(await checkPlanVersionCurrent(root, 's1', '.agent/plans/a.md')).toEqual({ ok: false, latest: '.agent/plans/b.md' });
  });
});

describe('diffPlanMarkdown', () => {
  it('counts added and removed lines and names the sections that changed', () => {
    const before = ['# Plan', '', '## Approach', 'Use the cache.', '', '## Validation', 'Run the tests.'].join('\n');
    const after = ['# Plan', '', '## Approach', 'Use the cache.', 'Drop the migration.', '', '## Validation', 'Run the tests.', 'Run the smoke check.'].join('\n');
    expect(diffPlanMarkdown(before, after)).toEqual({ added: 2, removed: 0, sectionsChanged: ['Approach', 'Validation'] });
  });

  it('reports no change for identical text and counts a repeated line by how often it appears', () => {
    expect(diffPlanMarkdown('same\n', 'same\n')).toEqual({ added: 0, removed: 0, sectionsChanged: [] });
    expect(diffPlanMarkdown('x\nx\n', 'x\n')).toEqual({ added: 0, removed: 1, sectionsChanged: [] });
  });

  it('describes the change in one line', () => {
    expect(describePlanChanges(undefined)).toBe('First version of this plan.');
    expect(describePlanChanges({ added: 0, removed: 0, sectionsChanged: [] })).toBe('No lines changed.');
    expect(describePlanChanges({ added: 3, removed: 1, sectionsChanged: ['Approach'] })).toBe('+3 / −1 lines; sections changed: Approach.');
  });
});

describe('planSteps', () => {
  it('lists each ### heading as a step, in order, without markdown marks', () => {
    const plan = ['## Implementation Milestones', '### Milestone 1 — Confirm ownership', 'text', '### **Milestone 2** — Implement'].join('\n');
    expect(planSteps(plan)).toEqual([
      { index: 0, title: 'Milestone 1 — Confirm ownership' },
      { index: 1, title: 'Milestone 2 — Implement' },
    ]);
  });

  it('lists the numbered milestones of a plan that has no ### headings', () => {
    const plan = ['## Summary', '1. not a step', '## Implementation Milestones', '1. `src/a.js`: add the lookup', '   1. nested detail', '2) Run the tests', `3. ${'long '.repeat(60)}`, '## Validation Plan', '1. npm test'].join('\n');
    const steps = planSteps(plan);
    expect(steps.map((step) => step.title).slice(0, 2)).toEqual(['src/a.js: add the lookup', 'Run the tests']);
    expect(steps).toHaveLength(3);
    expect(steps[2]!.title.length).toBeLessThanOrEqual(120);
  });

  it('takes the milestones and not another section that has ### headings', () => {
    expect(planSteps('## Approach\n### Assumptions\n- one\n## Implementation Milestones\n1. Add it\n2. Test it').map((step) => step.title)).toEqual(['Add it', 'Test it']);
  });

  it('has no steps when the plan has neither, so a comment covers the whole plan', () => {
    expect(planSteps('## Approach\nOne paragraph.')).toEqual([]);
  });
});

describe('revision thread', () => {
  const messages: ChatMessage[] = [
    { role: 'system', content: 'contract' },
    { role: 'user', content: 'plan the cache' },
    { role: 'assistant', content: 'plan written' },
  ];

  it('returns the thread for the same version only', async () => {
    await saveRevisionThread(root, 's1', { filePath: '.agent/plans/b.md', messages });
    expect(await readRevisionThread(root, 's1', '.agent/plans/b.md')).toEqual(messages);
    expect(await readRevisionThread(root, 's1', '.agent/plans/a.md')).toBeNull();
    expect(await readRevisionThread(root, 's2', '.agent/plans/b.md')).toBeNull();
  });

  it('returns nothing when no thread was saved', async () => {
    expect(await readRevisionThread(root, 's1', '.agent/plans/b.md')).toBeNull();
  });
});

describe('buildPlanRevisionDirective', () => {
  it('carries the comments, the step and the current plan, and asks for the whole plan back', () => {
    const text = buildPlanRevisionDirective({ basePlan: '## Approach\nUse Redis.', comments: 'Use the existing cache', stepTitle: 'Milestone 2' });
    expect(text).toContain('Use the existing cache');
    expect(text).toContain('step "Milestone 2"');
    expect(text).toContain('Use Redis.');
    expect(text).toContain('write_plan_artifact');
  });

  it('clips a very long plan so the directive stays bounded', () => {
    const text = buildPlanRevisionDirective({ basePlan: 'x'.repeat(40_000), comments: 'shorter' });
    expect(text.length).toBeLessThan(26_000);
    expect(text).toContain('plan clipped');
    expect(text).toContain('Their comments cover the whole plan.');
  });
});
