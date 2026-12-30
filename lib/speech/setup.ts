import { existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { findModels, type ModelScan } from './discover';
import { backendForThisMac, SMALL_MODEL, venvPython, whisperDir, venvDir, workerScript, type Backend } from './paths';
import { choosePython, type PythonChoice, type Probe } from './python';
import { buildSetupPlan, type PlanStep } from './setupPlan';
import { setupStatus, startSetup, type SetupState } from './setupJob';

const READY_FILE = () => path.join(whisperDir(), 'ready.json');

/** The Set up result for this Mac: remembered once the runtime has started, and kept only for this backend. */
export function isSetUp(backend: Backend = backendForThisMac()): boolean {
  if (!existsSync(venvPython())) return false;
  try {
    return (JSON.parse(readFileSync(READY_FILE(), 'utf8')) as { backend?: string }).backend === backend;
  } catch {
    return false;
  }
}

export function markSetUp(backend: Backend = backendForThisMac()): void {
  mkdirSync(whisperDir(), { recursive: true });
  writeFileSync(READY_FILE(), JSON.stringify({ backend, checkedAt: new Date().toISOString() }));
}

export interface SetupPlanView {
  python: PythonChoice | null;
  /** The message to show when no Python can be used. */
  pythonProblem: string | null;
  backend: Backend;
  venv: string;
  steps: PlanStep[];
  /** A usable model was found, so no download is offered. */
  hasUsableModel: boolean;
  /** Offered only when no usable model is found. */
  smallModel: { repo: string; approxSize: string } | null;
  scan: ModelScan;
}

/** What Set up would do, for the person to read before clicking. Nothing is installed or downloaded here. */
export async function planView(opts: { download: boolean; extraFolder?: string; probe?: Probe; home?: string }): Promise<SetupPlanView> {
  const backend = backendForThisMac();
  const scan = await findModels({ backend, extraFolder: opts.extraFolder, home: opts.home });
  const hasUsableModel = scan.usable.length > 0;
  const smallModel = hasUsableModel ? null : SMALL_MODEL[backend];
  const python = await choosePython(opts.probe);
  const venv = venvDir();
  const view: SetupPlanView = {
    python,
    pythonProblem: python ? null : 'No Python 3.9 or newer was found. Install Python 3.12 with brew install python@3.12, then try again.',
    backend,
    venv,
    steps: [],
    hasUsableModel,
    smallModel,
    scan,
  };
  if (!python) return view;
  view.steps = buildSetupPlan({
    python,
    venv,
    backend,
    worker: workerScript(),
    downloadRepo: opts.download && smallModel ? smallModel : null,
  }).filter((step) => step.id !== 'venv' || !existsSync(venvPython()));
  return view;
}

export interface SetupView extends SetupState {
  setUp: boolean;
  backend: Backend;
  venv: string;
}

export function setupView(): SetupView {
  return { ...setupStatus(), setUp: isSetUp(), backend: backendForThisMac(), venv: venvDir() };
}

/** Starts Set up. A running install is not started again. Returns false when one is already running. */
export async function beginSetup(opts: { download: boolean; resume: boolean; probe?: Probe; extraFolder?: string }): Promise<{ started: boolean; plan: SetupPlanView }> {
  const plan = await planView({ download: opts.download, probe: opts.probe, extraFolder: opts.extraFolder });
  if (!plan.python) return { started: false, plan };
  const started = startSetup(plan.steps, { resume: opts.resume, onDone: () => markSetUp(plan.backend) });
  return { started, plan };
}
