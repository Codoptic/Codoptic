import { describe, expect, it } from 'vitest';
import { buildSetupPlan } from '../setupPlan';

const base = { python: { command: 'python3.12', version: '3.12' }, venv: '/state/whisper/venv', worker: '/repo/lib/speech/whisper_worker.py' };

describe('buildSetupPlan', () => {
  it('makes the venv, updates pip, installs mlx-whisper and checks the runtime, in that order', () => {
    const steps = buildSetupPlan({ ...base, backend: 'mlx', downloadRepo: null });
    expect(steps.map((step) => step.id)).toEqual(['venv', 'pip', 'install', 'check']);
    expect(steps[0]?.argv).toEqual(['python3.12', '-m', 'venv', '/state/whisper/venv']);
    expect(steps[2]?.argv).toEqual(['/state/whisper/venv/bin/python', '-m', 'pip', 'install', 'mlx-whisper']);
    expect(steps[3]?.argv).toEqual(['/state/whisper/venv/bin/python', '/repo/lib/speech/whisper_worker.py', '--check']);
  });

  it('installs faster-whisper off Apple Silicon', () => {
    const steps = buildSetupPlan({ ...base, backend: 'faster-whisper', downloadRepo: null });
    expect(steps.find((step) => step.id === 'install')?.argv.at(-1)).toBe('faster-whisper');
  });

  it('adds the small model download only when one is offered, and says its size', () => {
    const steps = buildSetupPlan({ ...base, backend: 'mlx', downloadRepo: { repo: 'mlx-community/whisper-small-mlx', approxSize: 'about 0.5 GB' } });
    const download = steps.find((step) => step.id === 'download');
    expect(download?.label).toContain('about 0.5 GB');
    expect(download?.argv).toEqual(['/state/whisper/venv/bin/python', '/repo/lib/speech/whisper_worker.py', '--prefetch', 'mlx-community/whisper-small-mlx']);
    expect(steps.map((step) => step.id)).toEqual(['venv', 'pip', 'install', 'download', 'check']);
  });
});
