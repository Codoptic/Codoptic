import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { getEventStore } from './eventStore';
import type { CodeAgentContext } from './tools/context';

type Proposal = Extract<AgentSSEEvent, { type: 'diff_proposed' }>;

/**
 * The changes a Confirm-mode run had proposed when the server stopped. They are held in memory while a run works, and the
 * run's log keeps each one whole for the page, so a run that starts again takes them from there. One whose text the log
 * would have altered (a hidden secret) is not in it, and one already on disk was accepted: neither comes back.
 */
export async function savedProposals(runId: string, root: string): Promise<Proposal[]> {
  const latest = new Map<string, Proposal>();
  for (const event of await getEventStore().list(runId)) {
    const shown = event.type === 'page.event' ? (event.payload as AgentSSEEvent) : null;
    if (shown?.type === 'diff_proposed') latest.set(shown.filePath, shown);
  }
  const waiting: Proposal[] = [];
  for (const proposal of latest.values()) {
    const onDisk = await fs.readFile(path.join(root, proposal.filePath), 'utf8').catch(() => null);
    if (onDisk !== proposal.newContent) waiting.push(proposal);
  }
  return waiting;
}

/** Puts them back as the run's own proposals, on the cards the person already has. */
export async function restoreProposals(ctx: CodeAgentContext, proposals: Proposal[]): Promise<void> {
  for (const proposal of proposals) {
    ctx.proposedFiles.add(proposal.filePath);
    ctx.proposedLedger.set(proposal.filePath, { beforeContent: proposal.oldContent, afterContent: proposal.newContent, existedBefore: proposal.oldContent !== '', card: proposal.diffId });
    // Shown again so this run's own log has them too: it may be stopped in its turn.
    await ctx.emit(proposal);
  }
}
