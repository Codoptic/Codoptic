/**
 * Keep by picture. The design's boards, as the export draws them, after Keep must be the same as the version's boards. Tokens
 * are resolved to their values first, because Keep may give a screen's changed token a new name; the picture is what matters,
 * not the name. Two screens share a token, and a token the version removed, as the rule asks.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { designHtml } from '../../export/html';
import { applyChange, createDesign, duplicateDesign, readDesign, trashDesign } from '../../store';
import type { Design } from '../../types';
import { newJob, type StartInput } from '../run';
import { keepVersion } from '../keep';
import type { VersionsJob } from '../job';

let root: string;
beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'codesign-keep-picture-'));
  process.env.CODOPTIC_STATE_DIR = root;
});
afterAll(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  await rm(root, { recursive: true, force: true });
});

/** The board's drawing with each token reference replaced by its value: the same words in the same places give the same picture. */
function picture(design: Design, boardId: string): string {
  // The page's own token list is left out: only what is drawn counts, and a kept screen may carry its token under a new name.
  let html = designHtml(design, [boardId], { title: 'x' });
  html = html.slice(html.indexOf('<body>'));
  for (const t of design.tokens) html = html.split(`var(--${t.name})`).join(t.value);
  return html;
}

/** A design with two screens that share one colour token and one spacing token, and a title on each. */
async function twoScreens(): Promise<{ design: Design; boards: [string, string] }> {
  const made = await createDesign({ title: 'Picture check', kind: 'screen' });
  const first = made.boards[0]!.id;
  const tokens = await applyChange(made.id, {
    base: made.revision,
    by: 'person',
    ops: [
      { op: 'token.put', token: { name: 'colour-accent', value: '#1d4ed8', kind: 'colour' } },
      { op: 'token.put', token: { name: 'space-3', value: '12px', kind: 'space' } },
      { op: 'insert', board: first, at: { parent: 'root' }, element: { id: 'title', tag: 'h1', style: { color: 'var(--colour-accent)', padding: 'var(--space-3)' }, children: [{ text: 'Screen one' }] } },
    ],
    requestId: `seed-${made.id}`,
  });
  if (!tokens.ok) throw new Error('seed failed');
  const base = (await readDesign(made.id))!;
  const b1 = base.boards[0]!;
  const empty = { ...structuredClone(b1), id: 'screen-two', name: 'Screen two', x: b1.x + b1.w + 40, root: { ...structuredClone(b1.root), children: [] } };
  const added = await applyChange(made.id, { base: base.revision, by: 'person', ops: [{ op: 'board.add', board: empty, index: 1 }], requestId: `second-${made.id}` });
  if (!added.ok) throw new Error('second screen failed: ' + JSON.stringify(added).slice(0, 200));
  const inserted = await applyChange(made.id, {
    base: added.revision,
    by: 'person',
    ops: [{ op: 'insert', board: 'screen-two', at: { parent: (await readDesign(made.id))!.boards[1]!.root.id }, element: { id: 'title-two', tag: 'h1', style: { color: 'var(--colour-accent)', padding: 'var(--space-3)' }, children: [{ text: 'Screen two' }] } }],
    requestId: `second-title-${made.id}`,
  });
  if (!inserted.ok) throw new Error('second title failed: ' + JSON.stringify(inserted).slice(0, 200));
  const design = (await readDesign(made.id))!;
  return { design, boards: [design.boards[0]!.id, design.boards[1]!.id] };
}

/** A copy of the design, changed the way a version changes it: a new accent colour, the spacing token removed, a new title colour on screen one. */
async function versionOf(designId: string): Promise<string> {
  const copy = await duplicateDesign(designId);
  const current = (await readDesign(copy.id))!;
  const first = current.boards[0]!.id;
  const saved = await applyChange(copy.id, {
    base: current.revision,
    by: 'agent',
    ops: [
      { op: 'token.put', token: { name: 'colour-accent', value: '#b91c1c', kind: 'colour' } },
      // The padding that used the spacing token goes first, so the token is no longer in use and can be removed.
      { op: 'style', board: first, id: 'title', set: { color: 'var(--colour-accent)', padding: '' } },
      { op: 'style', board: current.boards[1]!.id, id: 'title-two', set: { padding: '' } },
      { op: 'token.remove', name: 'space-3' },
    ],
    requestId: `version-${copy.id}`,
  });
  if (!saved.ok) throw new Error('version change refused: ' + JSON.stringify(saved).slice(0, 300));
  return copy.id;
}

function jobFor(design: Design, copyId: string, boardId?: string): VersionsJob {
  const input: StartInput = { designId: design.id, baseRevision: design.revision, request: 'A page', count: 2, boardId };
  const job = newJob(input);
  job.versions[0] = { ...job.versions[0]!, status: 'done', copyId };
  return job;
}

const deps = { read: readDesign, applyChange, copyAssets: async () => undefined, discard: (id: string) => trashDesign(id) };

describe('Keep by picture', () => {
  it('one screen: after Keep the kept screen draws as the version did, and the other screen draws as it did before', async () => {
    const { design, boards } = await twoScreens();
    const versionCopy = await versionOf(design.id);
    const copy = (await readDesign(versionCopy))!;
    const other = picture(design, boards[1]);
    const copyPicture = picture(copy, boards[0]);
    const job = jobFor(design, versionCopy, boards[0]);
    const kept = await keepVersion(job, 1, deps, 'picture-one');
    expect(kept.ok).toBe(true);
    const after = (await readDesign(design.id))!;
    expect(picture(after, boards[0])).toBe(copyPicture);
    expect(picture(after, boards[1])).toBe(other);
    // The version's token is used only by the kept screen; the shared one is not renamed for the other screen.
    expect(after.tokens.some((t) => t.name === 'space-3'), JSON.stringify(after.tokens.map((t) => t.name))).toBe(true);
  });

  it('whole design: after Keep every screen draws as the version did, and the removed token is gone', async () => {
    const { design, boards } = await twoScreens();
    const versionCopy = await versionOf(design.id);
    const copy = (await readDesign(versionCopy))!;
    const expected = copy.boards.map((b) => picture(copy, b.id));
    const job = jobFor(design, versionCopy);
    const kept = await keepVersion(job, 1, deps, 'picture-all');
    expect(kept.ok).toBe(true);
    const after = (await readDesign(design.id))!;
    expect(after.boards.map((b) => picture(after, b.id))).toEqual(expected);
    expect(after.tokens.some((t) => t.name === 'space-3')).toBe(false);
    void boards;
  });
});
