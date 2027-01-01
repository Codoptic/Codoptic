import { z } from 'zod';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { ImproveSettingsSchema } from '@/lib/code-space/runtime/goalStore';
import { commandBaseEnv } from '@/lib/code-space/runtime/terminalRunner';
import { startPoint } from '@/lib/improve/gitPorts';
import { runMeasure } from '@/lib/improve/measure';

export const runtime = 'nodejs';

const TRY_TIMEOUT_MS = 120_000;
const Body = ImproveSettingsSchema.pick({ command: true, rule: true }).extend({ projectRoot: z.string().min(1).max(1_000) });

/**
 * "Try the measure" on the card: one run of the command in the project that shows the number it read, or why none was found. Nothing is kept and nothing is changed. The run is sandboxed like the run's own commands.
 */
export async function POST(req: Request) {
  // Read with a limit like the other routes: a body of any size is refused before it is buffered (audit API-7).
  const read = await readJsonBody(req, BODY_LIMITS.small);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return Response.json({ ok: false, error: 'The measure is not complete: check the command and the number rule.' }, { status: 400 });
  const { projectRoot, command, rule } = parsed.data;
  let uncommitted: number;
  try {
    uncommitted = startPoint(projectRoot).uncommitted;
  } catch (error) {
    return Response.json({ ok: false, error: (error as Error).message });
  }
  const notices = uncommitted > 0 ? [`${uncommitted} ${uncommitted === 1 ? 'file' : 'files'} with unsaved changes ${uncommitted === 1 ? 'is' : 'are'} left out: a run starts from the last commit.`] : [];
  const run = await runMeasure({ command, cwd: projectRoot, rule, timeoutMs: TRY_TIMEOUT_MS, sandbox: { protectProject: true }, env: commandBaseEnv(), signal: req.signal });
  if (!run.ok) return Response.json({ ok: false, error: run.error ?? 'No number was read.', sample: run.sample ?? '', notices });
  return Response.json({ ok: true, value: run.value, sample: run.sample ?? '', notices, sandboxed: run.sandboxed === true });
}
