import path from 'node:path';
import type { PythonChoice } from './python';
import type { Backend } from './paths';

export type StepId = 'venv' | 'pip' | 'install' | 'download' | 'check';

export interface PlanStep {
  id: StepId;
  /** What the person reads before and during the step. */
  label: string;
  /** The exact command, as argv. The first item is the program. */
  argv: string[];
}

export interface SetupPlanInput {
  python: PythonChoice;
  venv: string;
  backend: Backend;
  worker: string;
  /** Include the small model download. Only offered when no usable model is found. */
  downloadRepo: { repo: string; approxSize: string } | null;
}

const PACKAGE: Record<Backend, string> = { mlx: 'mlx-whisper', 'faster-whisper': 'faster-whisper' };

/** The steps Set up runs, in order. Nothing runs until the person clicks Set up. */
export function buildSetupPlan(input: SetupPlanInput): PlanStep[] {
  const py = path.join(input.venv, 'bin', 'python');
  const steps: PlanStep[] = [
    { id: 'venv', label: `Make a Python environment in ${input.venv}`, argv: [input.python.command, '-m', 'venv', input.venv] },
    { id: 'pip', label: 'Update pip inside that environment', argv: [py, '-m', 'pip', 'install', '--upgrade', 'pip'] },
    {
      id: 'install',
      label: `Install ${PACKAGE[input.backend]} from PyPI (roughly 200 to 400 MB with its dependencies)`,
      argv: [py, '-m', 'pip', 'install', PACKAGE[input.backend]],
    },
  ];
  if (input.downloadRepo) {
    steps.push({
      id: 'download',
      label: `Download ${input.downloadRepo.repo} from Hugging Face (${input.downloadRepo.approxSize})`,
      argv: [py, input.worker, '--prefetch', input.downloadRepo.repo],
    });
  }
  steps.push({ id: 'check', label: 'Check that the speech runtime starts', argv: [py, input.worker, '--check'] });
  return steps;
}
