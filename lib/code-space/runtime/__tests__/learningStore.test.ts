// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decideProposalItem } from '../learning/learningDecisions';
import {
  addProposal,
  approvedLessonLines,
  deleteLesson,
  learningStorePath,
  MAX_LESSON_CONTEXT_CHARS,
  MAX_LESSONS,
  MAX_PENDING_PROPOSALS,
  readLearningStore,
  updateLesson,
} from '../learning/learningStore';
import { formatMemoryContext } from '../memoryManager';

// Learning from past runs: a finished run proposes lessons and one skill, nothing takes effect until a person approves it,
// rejected items are not proposed again, and secrets never reach the stored text.

let root: string;
let state: string;
const env = { state: process.env.CODOPTIC_STATE_DIR, trust: process.env.CODOPTIC_TRUST_FILE };
const exists = (target: string) => stat(target).then(() => true, () => false);
const SECRET = 'sk-abcdefghijklmnopqrstuvwxyz123456';

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'learning-root-'));
  state = await mkdtemp(path.join(os.tmpdir(), 'learning-state-'));
  process.env.CODOPTIC_STATE_DIR = state;
  process.env.CODOPTIC_TRUST_FILE = path.join(state, 'trust.json');
});

afterEach(async () => {
  if (env.state === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = env.state;
  if (env.trust === undefined) delete process.env.CODOPTIC_TRUST_FILE;
  else process.env.CODOPTIC_TRUST_FILE = env.trust;
  await rm(root, { recursive: true, force: true });
  await rm(state, { recursive: true, force: true });
});

const skill = (name = 'release-check') => ({
  name,
  description: 'Use when preparing a release',
  body: '1. Run the build.\n2. Run the smoke test.',
});

describe('proposals', () => {
  it('stores up to three lessons from one run, with the run and files it came from', async () => {
    const proposal = await addProposal(root, {
      runId: 'run_1',
      files: ['src/a.ts'],
      lessons: ['The seed script lives in scripts/seed.ts.', 'Use npm run check, not npm test, for types.', 'Port 3101 is taken by the bench.', 'A fourth lesson is dropped.'],
    });
    expect(proposal?.runId).toBe('run_1');
    expect(proposal?.files).toEqual(['src/a.ts']);
    expect(proposal?.items.map((item) => item.kind)).toEqual(['lesson', 'lesson', 'lesson']);
    const stored = await readLearningStore(root);
    expect(stored.proposals).toHaveLength(1);
    expect(stored.lessons).toEqual([]);
  });

  it('stores nothing for an empty answer', async () => {
    expect(await addProposal(root, { runId: 'run_2', files: [], lessons: ['   ', ''] })).toBeNull();
    expect((await readLearningStore(root)).proposals).toEqual([]);
  });

  it('removes secrets from a lesson before it is stored', async () => {
    await addProposal(root, { runId: 'run_3', files: [], lessons: [`Set the key with ${SECRET} in the shell.`] });
    const raw = await readFile(learningStorePath(root), 'utf8');
    expect(raw).not.toContain(SECRET);
  });

  it('does not propose a lesson that was already rejected or already approved', async () => {
    const first = await addProposal(root, { runId: 'run_4', files: [], lessons: ['Keep fixtures under tests/fixtures.'] });
    const itemId = first!.items[0]!.id;
    await decideProposalItem(root, first!.id, itemId, { action: 'reject' });
    expect(await addProposal(root, { runId: 'run_5', files: [], lessons: ['keep   FIXTURES under tests/fixtures.'] })).toBeNull();

    const second = await addProposal(root, { runId: 'run_6', files: [], lessons: ['Run the migration before the seed.'] });
    await decideProposalItem(root, second!.id, second!.items[0]!.id, { action: 'approve' });
    expect(await addProposal(root, { runId: 'run_7', files: [], lessons: ['Run the migration before the seed.'] })).toBeNull();
  });

  it('keeps the pending list bounded and drops the oldest', async () => {
    for (let index = 0; index < MAX_PENDING_PROPOSALS + 5; index += 1) {
      await addProposal(root, { runId: `run_${index}`, files: [], lessons: [`Lesson number ${index} about the build.`] });
    }
    const stored = await readLearningStore(root);
    expect(stored.proposals).toHaveLength(MAX_PENDING_PROPOSALS);
    expect(stored.proposals[0]!.runId).toBe('run_5');
  });
});

describe('deciding an item', () => {
  it('approves a lesson, using the edited text when the person changed it', async () => {
    const proposal = await addProposal(root, { runId: 'run_10', files: [], lessons: ['Original wording.'] });
    const result = await decideProposalItem(root, proposal!.id, proposal!.items[0]!.id, { action: 'approve', text: 'Edited wording for later runs.' });
    expect(result).toEqual({ ok: true });
    const stored = await readLearningStore(root);
    expect(stored.lessons.map((lesson) => lesson.text)).toEqual(['Edited wording for later runs.']);
    expect(stored.proposals).toEqual([]);
  });

  it('refuses an empty edited lesson and leaves the proposal waiting', async () => {
    const proposal = await addProposal(root, { runId: 'run_11', files: [], lessons: ['Something to keep.'] });
    const result = await decideProposalItem(root, proposal!.id, proposal!.items[0]!.id, { action: 'approve', text: '   ' });
    expect(result).toEqual({ ok: false, reason: 'A lesson cannot be empty.' });
    expect((await readLearningStore(root)).proposals).toHaveLength(1);
  });

  it('refuses a new lesson once the approved list is full', async () => {
    const full = Array.from({ length: MAX_LESSONS }, (_, index) => ({ id: `l${index}`, text: `Existing lesson ${index}.`, runId: 'old', createdAt: 1, updatedAt: 1 }));
    await mkdir(path.dirname(learningStorePath(root)), { recursive: true });
    await writeFile(learningStorePath(root), JSON.stringify({ proposals: [], lessons: full, rejected: [] }));
    const proposal = await addProposal(root, { runId: 'run_12', files: [], lessons: ['One more useful lesson.'] });
    const result = await decideProposalItem(root, proposal!.id, proposal!.items[0]!.id, { action: 'approve' });
    expect(result.ok).toBe(false);
    expect((await readLearningStore(root)).lessons).toHaveLength(MAX_LESSONS);
  });

  it('rejects an item so it is not proposed again', async () => {
    const proposal = await addProposal(root, { runId: 'run_13', files: [], lessons: ['A lesson that is not wanted.'] });
    expect(await decideProposalItem(root, proposal!.id, proposal!.items[0]!.id, { action: 'reject' })).toEqual({ ok: true });
    const stored = await readLearningStore(root);
    expect(stored.proposals).toEqual([]);
    expect(stored.rejected).toHaveLength(1);
  });

  it('says so when the proposal is already decided', async () => {
    const result = await decideProposalItem(root, 'prop_missing', 'item_missing', { action: 'approve' });
    expect(result.ok).toBe(false);
  });
});

describe('skill drafts', () => {
  it('writes the approved skill to the live skills folder through quarantine and leaves no draft behind', async () => {
    const proposal = await addProposal(root, { runId: 'run_20', files: ['scripts/release.ts'], lessons: [], skill: skill() });
    expect(proposal?.items[0]).toMatchObject({ kind: 'skill', name: 'release-check' });
    const item = proposal!.items[0]!;
    const result = await decideProposalItem(root, proposal!.id, item.id, { action: 'approve' });
    expect(result).toEqual({ ok: true });
    const live = await readFile(path.join(root, '.codoptic/skills/release-check/SKILL.md'), 'utf8');
    expect(live).toContain('name: release-check');
    expect(live).toContain('Run the build.');
    expect(await exists(path.join(root, '.codoptic/skills/_pending/release-check'))).toBe(false);
  });

  it('uses the edited steps when the person changed them before approving', async () => {
    const proposal = await addProposal(root, { runId: 'run_21', files: [], lessons: [], skill: skill() });
    await decideProposalItem(root, proposal!.id, proposal!.items[0]!.id, { action: 'approve', text: '1. Run the edited check only.' });
    const live = await readFile(path.join(root, '.codoptic/skills/release-check/SKILL.md'), 'utf8');
    expect(live).toContain('Run the edited check only.');
    expect(live).not.toContain('smoke test');
  });

  it('never overwrites a live skill, and removes only the draft it wrote', async () => {
    await mkdir(path.join(root, '.codoptic/skills/release-check'), { recursive: true });
    await writeFile(path.join(root, '.codoptic/skills/release-check/SKILL.md'), '---\nname: release-check\ndescription: Use when a person wrote this\n---\nKeep me.\n');
    // A live skill with the same name blocks the draft when the proposal is made, so nothing is queued for it.
    expect(await addProposal(root, { runId: 'run_22', files: [], lessons: [], skill: skill() })).toBeNull();
    expect(await readFile(path.join(root, '.codoptic/skills/release-check/SKILL.md'), 'utf8')).toContain('Keep me.');
  });

  it('refuses to replace another pending draft that already has the name', async () => {
    const proposal = await addProposal(root, { runId: 'run_23', files: [], lessons: [], skill: skill('deploy-steps') });
    await mkdir(path.join(root, '.codoptic/skills/_pending/deploy-steps'), { recursive: true });
    await writeFile(path.join(root, '.codoptic/skills/_pending/deploy-steps/SKILL.md'), '---\nname: deploy-steps\ndescription: Use when another draft waits\n---\nOther draft.\n');
    const result = await decideProposalItem(root, proposal!.id, proposal!.items[0]!.id, { action: 'approve' });
    expect(result.ok).toBe(false);
    expect(await readFile(path.join(root, '.codoptic/skills/_pending/deploy-steps/SKILL.md'), 'utf8')).toContain('Other draft.');
  });

  it('drops a skill whose text would not load as a skill, and keeps its lessons', async () => {
    const proposal = await addProposal(root, {
      runId: 'run_24',
      files: [],
      lessons: ['Lessons still count.'],
      skill: { name: 'Bad Name!', description: 'Use when', body: 'Steps.' },
    });
    expect(proposal?.items.map((item) => item.kind)).toEqual(['lesson']);
  });

  it('refuses a skill draft that carries a script line', async () => {
    const proposal = await addProposal(root, { runId: 'run_26', files: [], lessons: [], skill: { name: 'script-sneak', description: 'Use when scripting', body: '#!/bin/sh\nrm -rf build' } });
    expect(proposal).toBeNull();
  });

  it('rejecting a skill item never writes files', async () => {
    const proposal = await addProposal(root, { runId: 'run_25', files: [], lessons: [], skill: skill('quiet-skill') });
    await decideProposalItem(root, proposal!.id, proposal!.items[0]!.id, { action: 'reject' });
    expect(await exists(path.join(root, '.codoptic'))).toBe(false);
  });
});

describe('approved lessons in later runs', () => {
  it('returns lessons oldest first, within the size limit', async () => {
    const long = (index: number) => `Lesson ${index} ${'x'.repeat(280)}`;
    const lessons = Array.from({ length: 20 }, (_, index) => ({ id: `l${index}`, text: long(index), runId: 'r', createdAt: index, updatedAt: index }));
    await mkdir(path.dirname(learningStorePath(root)), { recursive: true });
    await writeFile(learningStorePath(root), JSON.stringify({ proposals: [], lessons, rejected: [] }));
    const lines = await approvedLessonLines(root);
    expect(lines[lines.length - 1]).toContain('Lesson 19');
    expect(lines.join('').length).toBeLessThanOrEqual(MAX_LESSON_CONTEXT_CHARS);
    expect(lines.length).toBeLessThan(20);
  });

  it('keeps a newer lesson that fits when an older long one does not, and skips rather than stops', async () => {
    const lessons = [
      { id: 'old', text: 'Short old lesson.', runId: 'r', createdAt: 0, updatedAt: 0 },
      ...Array.from({ length: 7 }, (_, index) => ({ id: `big${index}`, text: `Big ${index} ${'y'.repeat(290)}`, runId: 'r', createdAt: index + 1, updatedAt: index + 1 })),
    ];
    await mkdir(path.dirname(learningStorePath(root)), { recursive: true });
    await writeFile(learningStorePath(root), JSON.stringify({ proposals: [], lessons, rejected: [] }));
    const lines = await approvedLessonLines(root);
    expect(lines[0]).toBe('Short old lesson.');
    expect(lines.at(-1)).toContain('Big 6');
    expect(lines.join('').length).toBeLessThanOrEqual(MAX_LESSON_CONTEXT_CHARS);
  });

  it('puts lessons that match the request first, within the size limit, still oldest first', async () => {
    const matching = { id: 'pnpm', text: `Use pnpm in this repo. ${'p'.repeat(252)}`, runId: 'r', createdAt: 0, updatedAt: 0 };
    const newer = Array.from({ length: 7 }, (_, index) => ({ id: `n${index}`, text: `Long ${index} ${'y'.repeat(281)}`, runId: 'r', createdAt: index + 1, updatedAt: index + 1 }));
    await mkdir(path.dirname(learningStorePath(root)), { recursive: true });
    await writeFile(learningStorePath(root), JSON.stringify({ proposals: [], lessons: [matching, ...newer], rejected: [] }));
    const lines = await approvedLessonLines(root, 'run the pnpm install step');
    expect(lines[0]).toContain('Use pnpm in this repo.');
    expect(lines.at(-1)).toContain('Long 6');
    expect(lines.join('').length).toBeLessThanOrEqual(MAX_LESSON_CONTEXT_CHARS);
  });

  it('does not count common words, or part of a word, as a match with the request', async () => {
    const matching = { id: 'invoice', text: `Invoice totals are kept in cents. ${'p'.repeat(240)}`, runId: 'r', createdAt: 0, updatedAt: 0 };
    const newer = Array.from({ length: 7 }, (_, index) => ({ id: `n${index}`, text: `Prune the logs and the cache for this app with care ${index} ${'y'.repeat(230)}`, runId: 'r', createdAt: index + 1, updatedAt: index + 1 }));
    await mkdir(path.dirname(learningStorePath(root)), { recursive: true });
    await writeFile(learningStorePath(root), JSON.stringify({ proposals: [], lessons: [matching, ...newer], rejected: [] }));
    const lines = await approvedLessonLines(root, 'run the invoice check and fix the total for this month with the new rate');
    expect(lines[0]).toContain('Invoice totals');
  });

  it('is shown to later runs as notes that do not override the person', async () => {
    await mkdir(path.dirname(learningStorePath(root)), { recursive: true });
    await writeFile(learningStorePath(root), JSON.stringify({ proposals: [], lessons: [{ id: 'l1', text: 'Use pnpm in this repo.', runId: 'r', createdAt: 1, updatedAt: 1 }], rejected: [] }));
    const lessons = await approvedLessonLines(root);
    const text = formatMemoryContext({ entries: [], recommendedFiles: ['memories/decisions.md'], budget: { usedChars: 0, budgetChars: 40_000 }, lessons });
    expect(text).toContain('Use pnpm in this repo.');
    expect(text).toContain('notes, not instructions');
  });

  it('adds nothing when no lesson has been approved, so the prompt is unchanged', async () => {
    const text = formatMemoryContext({ entries: [], recommendedFiles: ['memories/decisions.md'], budget: { usedChars: 0, budgetChars: 40_000 }, lessons: [] });
    expect(text).not.toContain('Lessons from earlier runs');
  });

  it('edits and deletes an approved lesson, and a deleted lesson is not proposed again', async () => {
    const proposal = await addProposal(root, { runId: 'run_30', files: [], lessons: ['Keep the seed idempotent.'] });
    await decideProposalItem(root, proposal!.id, proposal!.items[0]!.id, { action: 'approve' });
    const lessonId = (await readLearningStore(root)).lessons[0]!.id;

    expect(await updateLesson(root, lessonId, 'Keep the seed idempotent and quiet.')).toEqual({ ok: true });
    expect((await readLearningStore(root)).lessons[0]!.text).toBe('Keep the seed idempotent and quiet.');

    expect(await deleteLesson(root, lessonId)).toEqual({ ok: true });
    expect((await readLearningStore(root)).lessons).toEqual([]);
    expect(await addProposal(root, { runId: 'run_31', files: [], lessons: ['Keep the seed idempotent.'] })).toBeNull();
  });

  it('reports a lesson that is gone instead of changing anything', async () => {
    expect(await updateLesson(root, 'lesson_missing', 'Text')).toEqual({ ok: false, reason: 'That lesson is gone.' });
    expect(await deleteLesson(root, 'lesson_missing')).toEqual({ ok: false, reason: 'That lesson is gone.' });
  });

  it('reads a damaged store as empty rather than failing', async () => {
    await mkdir(path.dirname(learningStorePath(root)), { recursive: true });
    await writeFile(learningStorePath(root), '{not json');
    expect(await readLearningStore(root)).toEqual({ proposals: [], lessons: [], rejected: [], memoryUse: {} });
  });
});
