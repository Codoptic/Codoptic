import { NextResponse } from 'next/server';
import { discardRun, isRunning } from '@/lib/research/runs';
import { deleteRecord, loadRecord } from '@/lib/research/store';

export const runtime = 'nodejs';

type Params = { params: Promise<{ id: string }> };

/** One report, with its sources, findings, claims and Markdown. */
export async function GET(_req: Request, { params }: Params) {
  const { id } = await params;
  const record = await loadRecord(id).catch(() => null);
  if (!record) return NextResponse.json({ error: 'There is no such report.' }, { status: 404 });
  return NextResponse.json({ record, running: isRunning(id) });
}

/** Deletes a report. A run still going is stopped first. */
export async function DELETE(_req: Request, { params }: Params) {
  const { id } = await params;
  discardRun(id);
  try {
    const removed = await deleteRecord(id);
    return removed ? NextResponse.json({ ok: true }) : NextResponse.json({ error: 'There is no such report.' }, { status: 404 });
  } catch {
    return NextResponse.json({ error: 'There is no such report.' }, { status: 404 });
  }
}
