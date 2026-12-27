import { DEFAULT_LIMITS, type ReadLimits } from './limits';
import { extractTarget } from './extract';
import { readPart, traceTerm } from './trace';
import type { TargetRecord } from './target';

/**
 * The reader's child process. It takes one job over IPC, answers, and exits. Started by runner.ts with tsx, so
 * the server's event loop never runs a read.
 */
type Job = { task: 'scan'; record: TargetRecord; limits?: ReadLimits } | { task: 'trace'; record: TargetRecord; term: string } | { task: 'read'; record: TargetRecord; file: string; near?: string; page?: number };

process.on('message', (job: Job) => {
  let reply: { ok: boolean; result?: unknown; message?: string };
  try {
    // Progress goes to the server as it happens; the answer comes last and ends the child.
    const progress = (message: string) => process.send?.({ progress: message });
    const result = job.task === 'scan' ? extractTarget(job.record, job.limits ?? DEFAULT_LIMITS, progress) : job.task === 'read' ? readPart(job.record, job) : traceTerm(job.record, job.term);
    reply = { ok: true, result };
  } catch (error) {
    reply = { ok: false, message: (error as Error).message };
  }
  process.send?.(reply, () => process.exit(0));
});
