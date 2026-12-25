import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getEventStore } from '../eventStore';
import { createAgentEvent } from '../events';
import { restoreProposals, savedProposals } from '../savedProposals';
import type { CodeAgentContext } from '../tools/context';

let root = '';
beforeEach(() => {
  root = mkdtempSync(path.join(process.cwd(), '.tmp-saved-proposals-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const runId = `run:saved-${process.pid}-${Date.now()}`;
const propose = (filePath: string, oldContent: string, newContent: string) =>
  getEventStore().append(createAgentEvent({ type: 'page.event', projectId: 'p', sessionId: 's', runId, payload: { type: 'diff_proposed', diffId: `patch:${runId}:${filePath}`, filePath, oldContent, newContent, explanation: '', unifiedDiff: '', autoApplied: false } }));

it('brings back the latest text of each proposal that was not accepted, on its own card', async () => {
  await propose('a.js', '', 'one');
  await propose('a.js', '', 'one two');
  await propose('kept.js', 'old', 'accepted');
  writeFileSync(path.join(root, 'kept.js'), 'accepted');

  const found = await savedProposals(runId, root);
  expect(found.map((item) => [item.filePath, item.newContent])).toEqual([['a.js', 'one two']]);

  const emit = vi.fn();
  const ctx = { proposedFiles: new Set(), proposedLedger: new Map(), emit } as unknown as CodeAgentContext;
  await restoreProposals(ctx, found);
  expect(ctx.proposedLedger.get('a.js')).toEqual({ beforeContent: '', afterContent: 'one two', existedBefore: false, card: `patch:${runId}:a.js` });
  expect(emit).toHaveBeenCalledWith(found[0]);
});
