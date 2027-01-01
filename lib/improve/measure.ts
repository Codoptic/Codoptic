/**
 * Runs the person's measure command and reads one number from its output. Only what this module starts is ever stopped: the
 * command runs in its own process group, and Stop signals that group by the id recorded when it started (never a search by name).
 *
 * A missing number, a non-zero exit, a timeout, output past the cap and a run that was stopped are all errors, never a zero and
 * never a keep. The loop decides what an error means: an error on a change counts against the change; an outage does not.
 */
import { spawn, type ChildProcess } from 'node:child_process';

export const OUTPUT_CAP_BYTES = 1024 * 1024;

export type NumberRule = { kind: 'line'; pattern: string } | { kind: 'json'; path: string[] };

export type ParseResult = { ok: true; value: number } | { ok: false; error: string };

/** Reads the number by the person's rule. The pattern must match exactly once, with one capture group holding the number. */
export function readNumber(output: string, rule: NumberRule): ParseResult {
  if (Buffer.byteLength(output, 'utf8') > OUTPUT_CAP_BYTES) return { ok: false, error: 'The output is larger than 1 MB, so no number was read.' };
  if (rule.kind === 'json') {
    let node: unknown;
    try {
      node = JSON.parse(output.trim());
    } catch {
      return { ok: false, error: 'The output is not JSON, so no number was read.' };
    }
    for (const key of rule.path) {
      if (node && typeof node === 'object' && key in (node as Record<string, unknown>)) node = (node as Record<string, unknown>)[key];
      else return { ok: false, error: `The JSON has no field ${rule.path.join('.')}.` };
    }
    return typeof node === 'number' && Number.isFinite(node) ? { ok: true, value: node } : { ok: false, error: 'The field is not a finite number.' };
  }
  let re: RegExp;
  try {
    re = new RegExp(rule.pattern, 'g');
  } catch {
    return { ok: false, error: 'The number pattern is not a valid expression.' };
  }
  const found: number[] = [];
  for (const match of output.matchAll(re)) {
    const captured = match[1];
    if (captured === undefined) return { ok: false, error: 'The number pattern needs one group around the number.' };
    found.push(Number(captured));
  }
  if (found.length === 0) return { ok: false, error: 'No number matched the pattern.' };
  if (found.length > 1) return { ok: false, error: `The pattern matched ${found.length} times. Use a pattern that matches one number.` };
  const [value] = found;
  return Number.isFinite(value) ? { ok: true, value: value! } : { ok: false, error: 'The matched text is not a number.' };
}

export interface MeasureRun {
  ok: boolean;
  value?: number;
  error?: string;
  /** True when the run ended because Stop was pressed. Not a result about the change. */
  stopped?: boolean;
  exitCode?: number | null;
  durationMs: number;
}

export interface MeasureOptions {
  command: string;
  cwd: string;
  rule: NumberRule;
  timeoutMs: number;
  signal?: AbortSignal;
  /** Called with the process-group id as soon as the command starts, so the caller can record it. */
  onStart?: (pid: number) => void;
  env?: NodeJS.ProcessEnv;
}

/** Signals the group this module started. Never used to find processes by name. */
export function stopGroup(pid: number): void {
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    // Already finished.
  }
  const escalate = setTimeout(() => {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      // Already finished.
    }
  }, 2000);
  escalate.unref();
}

export function runMeasure(options: MeasureOptions): Promise<MeasureRun> {
  const started = Date.now();
  return new Promise<MeasureRun>((resolve) => {
    if (options.signal?.aborted) {
      resolve({ ok: false, stopped: true, error: 'Stopped before the measure started.', durationMs: 0 });
      return;
    }
    let child: ChildProcess;
    try {
      child = spawn('/bin/sh', ['-c', options.command], { cwd: options.cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: options.env ?? process.env });
    } catch (error) {
      resolve({ ok: false, error: `The measure could not start: ${(error as Error).message}`, durationMs: Date.now() - started });
      return;
    }
    const pid = child.pid;
    if (pid !== undefined) options.onStart?.(pid);
    let output = '';
    let bytes = 0;
    let overflow = false;
    let settled = false;
    let stopped = false;
    let timedOut = false;
    const finish = (run: Omit<MeasureRun, 'durationMs'>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      resolve({ ...run, durationMs: Date.now() - started });
    };
    const kill = () => {
      if (pid !== undefined) stopGroup(pid);
    };
    const onAbort = () => {
      stopped = true;
      kill();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, options.timeoutMs);
    options.signal?.addEventListener('abort', onAbort, { once: true });
    const collect = (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > OUTPUT_CAP_BYTES) {
        if (!overflow) kill();
        overflow = true;
        return;
      }
      output += chunk.toString('utf8');
    };
    child.stdout?.on('data', collect);
    child.stderr?.on('data', collect);
    child.on('error', (error) => finish({ ok: false, error: `The measure failed to run: ${error.message}` }));
    child.on('close', (code) => {
      if (stopped) return finish({ ok: false, stopped: true, error: 'Stopped during the measure.', exitCode: code });
      if (timedOut) return finish({ ok: false, error: `The measure took longer than ${Math.round(options.timeoutMs / 1000)} s.`, exitCode: code });
      if (overflow) return finish({ ok: false, error: 'The output is larger than 1 MB, so the measure was stopped.', exitCode: code });
      if (code !== 0) return finish({ ok: false, error: `The measure exited with code ${code}.`, exitCode: code });
      const parsed = readNumber(output, options.rule);
      if (!parsed.ok) return finish({ ok: false, error: parsed.error, exitCode: code });
      finish({ ok: true, value: parsed.value, exitCode: code });
    });
  });
}
