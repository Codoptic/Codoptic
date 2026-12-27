import { DEFAULT_LIMITS, type ReadLimits } from './limits';
import { extractTarget } from './extract';
import { traceTerm } from './trace';
import type { TargetRecord } from './target';

/**
 * The reader's child process. It takes one job over IPC, answers, and exits. Started by runner.ts with tsx, so
 * the server's event loop never runs a read.
 */
type Job = { task: 'scan'; record: TargetRecord; limits?: ReadLimits } | { task: 'trace'; record: TargetRecord; term: string };

process.on('message', (job: Job) => {
  let reply: { ok: boolean; result?: unknown; message?: string };
  try {
    const result = job.task === 'scan' ? extractTarget(job.record, job.limits ?? DEFAULT_LIMITS) : traceTerm(job.record, job.term);
    reply = { ok: true, result };
  } catch (error) {
    reply = { ok: false, message: (error as Error).message };
  }
  process.send?.(reply, () => process.exit(0));
});
