import { spawn } from 'node:child_process';
import { processShared } from '@/lib/processShared';
import type { PlanStep, StepId } from './setupPlan';

export type StepStatus = 'waiting' | 'running' | 'done' | 'skipped' | 'failed';
export type SetupStatus = 'idle' | 'running' | 'done' | 'failed';

export interface SetupStep {
  id: StepId;
  label: string;
  status: StepStatus;
}

export interface SetupState {
  status: SetupStatus;
  steps: SetupStep[];
  /** What went wrong, in words for the person, with what to do next. */
  error: string | null;
  /** The last lines the installer printed. */
  log: string[];
}

/** Runs one command and reports each line it prints. Resolves with the exit code. */
export type Runner = (argv: string[], onLine: (line: string) => void) => Promise<number>;

const LOG_LINES = 60;

const FAILURE: Record<StepId, string> = {
  venv: 'The Python environment could not be made. Check that Python 3.11 or newer is installed, then try again.',
  pip: 'pip could not be updated. Check the internet connection, then try again.',
  install: 'The speech package could not be installed. Check the internet connection, then try again.',
  download: 'The small model could not be downloaded. Check the internet connection, then try again.',
  check: 'The speech package was installed but would not start. Try again, or choose a model folder instead.',
};

const state = processShared('speech.setup', (): SetupState & { run: Promise<void> | null } => ({
  status: 'idle',
  steps: [],
  error: null,
  log: [],
  run: null,
}));

export function setupStatus(): SetupState {
  return { status: state.status, steps: state.steps.map((step) => ({ ...step })), error: state.error, log: [...state.log] };
}

/** Runs one command with a clean environment: no pip version check, and output as it happens. */
export const runCommand: Runner = (argv, onLine) =>
  new Promise((resolve) => {
    const [program = '', ...args] = argv;
    const child = spawn(program, args, {
      env: { ...process.env, PYTHONUNBUFFERED: '1', PIP_DISABLE_PIP_VERSION_CHECK: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const feed = (chunk: Buffer) => {
      for (const line of chunk.toString('utf8').split(/\r?\n/)) if (line.trim()) onLine(line.trim());
    };
    child.stdout.on('data', feed);
    child.stderr.on('data', feed);
    child.on('error', (error) => {
      onLine(error.message);
      resolve(127);
    });
    child.on('close', (code) => resolve(code ?? 1));
  });

function record(line: string): void {
  state.log = [...state.log, line].slice(-LOG_LINES);
}

/**
 * Start the steps in order. Retry (resume) keeps the steps that already worked and starts at the one that failed.
 * Returns false when a run is already going, so two clicks never run two installs.
 */
export function startSetup(steps: PlanStep[], opts: { run?: Runner; resume?: boolean; onDone?: () => void } = {}): boolean {
  if (state.status === 'running') return false;
  const run = opts.run ?? runCommand;
  const previous = new Map(state.steps.map((step) => [step.id, step.status]));
  const resume = Boolean(opts.resume) && state.status === 'failed';
  state.steps = steps.map((step) => ({
    id: step.id,
    label: step.label,
    status: resume && (previous.get(step.id) === 'done' || previous.get(step.id) === 'skipped') ? previous.get(step.id)! : 'waiting',
  }));
  state.status = 'running';
  state.error = null;
  if (!resume) state.log = [];
  state.run = runSteps(steps, run, opts.onDone).finally(() => {
    state.run = null;
  });
  return true;
}

async function runSteps(steps: PlanStep[], run: Runner, onDone?: () => void): Promise<void> {
  for (const [index, step] of steps.entries()) {
    const current = state.steps[index];
    if (!current) return;
    if (current.status === 'done' || current.status === 'skipped') continue;
    current.status = 'running';
    record(`$ ${step.argv.join(' ')}`);
    const code = await run(step.argv, record).catch(() => 1);
    if (code !== 0) {
      current.status = 'failed';
      const last = state.log.at(-1);
      state.error = `${FAILURE[step.id]}${last ? ` Last line: ${last}` : ''}`;
      state.status = 'failed';
      return;
    }
    current.status = 'done';
  }
  state.status = 'done';
  onDone?.();
}

/** For tests and for a retry after a crash: wait for the current run, if any. */
export async function settleSetup(): Promise<void> {
  await state.run;
}
