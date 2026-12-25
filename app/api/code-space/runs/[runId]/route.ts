import { NextResponse } from 'next/server';
import { getEventStore } from '@/lib/code-space/runtime';
import { listParkedToolCalls } from '@/lib/code-space/runtime/pendingToolApproval';
import { readRunRecord } from '@/lib/code-space/runtime/runIndex';
import { listActiveRuns } from '@/lib/code-space/runtime/runClients';
import { summariseRun } from '@/lib/code-space/runtime/runSnapshot';

export const runtime = 'nodejs';

/** A run id as the runtime makes it: `run:<time>:<random>`. Anything else is refused before it reaches a file name or a store key. */
const RUN_ID = /^run:[0-9]{1,16}:[a-z0-9]{1,16}$/;

/**
 * One run: its record (state, what it waits for, counts), the tool calls parked for a person's decision (by name only,
 * since a decision is made in Codoptic), and a summary from its events. `?summary=0` returns the record alone, which is
 * cheaper for a caller that only watches for a change.
 */
export async function GET(req: Request, { params: paramsPromise }: { params: Promise<{ runId: string }> }) {
  const { runId } = await paramsPromise;
  if (!RUN_ID.test(runId)) return NextResponse.json({ error: 'That is not a run id.' }, { status: 400 });

  const live = new Set(listActiveRuns().map((run) => run.runId));
  const record = await readRunRecord(runId, (id) => live.has(id));
  if (!record) return NextResponse.json({ error: 'That run does not exist. It may have been deleted.' }, { status: 404 });

  const { pid: _pid, version: _version, ...run } = record;
  const withSummary = new URL(req.url).searchParams.get('summary') !== '0';
  const approvals = live.has(runId) ? listParkedToolCalls(runId).map((call) => ({ id: call.toolCallId, tool: call.name })) : [];
  const summary = withSummary ? summariseRun(await getEventStore().list(runId, 0)) : undefined;
  return NextResponse.json({ run: { ...run, live: live.has(runId) }, approvals, summary });
}
