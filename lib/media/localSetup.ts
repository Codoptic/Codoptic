/**
 * Set up on this Mac for Z-Image Turbo, through mflux. The person reads the plan first; nothing is installed or fetched until a yes.
 * Licences and the size are from the research note (media_models.md): Z-Image Turbo is Apache-2.0, mflux is MIT, and the size is an
 * estimate, not measured. The mflux package name and the Hugging Face repo id are not re-checked on their official pages in this code.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { processShared } from '@/lib/processShared';
import { runCommand, type Runner } from '@/lib/speech/setupJob';
import { mediaRoot } from './store';

export const ZIMAGE_TURBO = {
  id: 'local/z-image-turbo',
  label: 'Z-Image Turbo on this Mac',
  repo: 'Tongyi-MAI/Z-Image-Turbo',
  licence: 'Apache-2.0',
  runtime: 'mflux',
  runtimeLicence: 'MIT',
  downloadSize: 'about 12 GB (an estimate; not measured)',
} as const;

export type LocalStepId = 'venv' | 'pip' | 'install' | 'weights';
export interface LocalStep { id: LocalStepId; label: string; argv: string[] }
export interface LocalPlan { venv: string; python: string; steps: LocalStep[] }

const FAILURE: Record<LocalStepId, string> = {
  venv: 'The Python environment could not be made. Check that Python 3.11 or newer is installed, then try again.',
  pip: 'pip could not be updated. Check the internet connection, then try again.',
  install: 'mflux could not be installed. Check the internet connection, then try again.',
  weights: 'The Z-Image Turbo model could not be downloaded. Check the internet connection and the free disk space, then try again.',
};

const venvOf = (): string => path.join(mediaRoot(), 'local-runner', 'venv');
const pythonOf = (venv: string): string => path.join(venv, 'bin', 'python');
const readyFile = (): string => path.join(mediaRoot(), 'local-runner', 'ready.json');

export function buildLocalPlan(input: { python: { command: string } }): LocalPlan {
  const venv = venvOf();
  const py = pythonOf(venv);
  return {
    venv,
    python: input.python.command,
    steps: [
      { id: 'venv', label: `Make a Python environment in ${venv}`, argv: [input.python.command, '-m', 'venv', venv] },
      { id: 'pip', label: 'Update pip inside that environment', argv: [py, '-m', 'pip', 'install', '--upgrade', 'pip'] },
      { id: 'install', label: `Install mflux (MIT licence) from PyPI`, argv: [py, '-m', 'pip', 'install', 'mflux'] },
      {
        id: 'weights',
        label: `Download ${ZIMAGE_TURBO.repo} (Apache-2.0, ${ZIMAGE_TURBO.downloadSize})`,
        argv: [py, '-c', `from huggingface_hub import snapshot_download; snapshot_download('${ZIMAGE_TURBO.repo}')`],
      },
    ],
  };
}

interface LocalState { status: 'idle' | 'running' | 'done' | 'failed'; error: string | null; run: Promise<void> | null }
const state = processShared('media.localSetup', (): LocalState => ({ status: 'idle', error: null, run: null }));

export function resetLocalSetupForTests(): void {
  state.status = 'idle';
  state.error = null;
  state.run = null;
}

export function isLocalSetUp(): boolean {
  if (!existsSync(pythonOf(venvOf()))) return false;
  try {
    return (JSON.parse(readFileSync(readyFile(), 'utf8')) as { model?: string }).model === ZIMAGE_TURBO.id;
  } catch {
    return false;
  }
}

export interface LocalSetupView {
  model: typeof ZIMAGE_TURBO;
  downloadSize: string;
  steps: LocalStep[];
  status: LocalState['status'];
  error: string | null;
  setUp: boolean;
}

export function localSetupView(input: { python: { command: string } }): LocalSetupView {
  const plan = buildLocalPlan(input);
  return { model: ZIMAGE_TURBO, downloadSize: ZIMAGE_TURBO.downloadSize, steps: plan.steps, status: state.status, error: state.error, setUp: isLocalSetUp() };
}

/** Starts the steps, only after the person said yes. A run that is going is not started again. */
export async function startLocalSetup(
  input: { python: { command: string }; approved: boolean },
  opts: { run?: Runner; waitForRun?: boolean } = {},
): Promise<{ started: boolean }> {
  if (!input.approved) return { started: false };
  if (state.status === 'running') return { started: false };
  const run = opts.run ?? runCommand;
  const plan = buildLocalPlan(input);
  state.status = 'running';
  state.error = null;
  state.run = (async () => {
    for (const step of plan.steps) {
      const code = await run(step.argv, () => undefined).catch(() => 1);
      if (code !== 0) {
        state.status = 'failed';
        state.error = FAILURE[step.id];
        return;
      }
    }
    mkdirSync(path.dirname(readyFile()), { recursive: true });
    writeFileSync(readyFile(), JSON.stringify({ model: ZIMAGE_TURBO.id, checkedAt: new Date().toISOString() }));
    state.status = 'done';
  })().finally(() => {
    state.run = null;
  });
  if (opts.waitForRun) await state.run;
  return { started: true };
}
