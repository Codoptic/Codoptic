/**
 * The set-up state of the local clip maker, as GET /api/costudio/clips/setup answers it. This is a copy of the contract's shape:
 * lib/costudio/clips/view.ts is the source, and the screens import from there once it is merged.
 */
export type ClipSetupView = {
  state: 'cannot' | 'notSetUp' | 'settingUp' | 'ready';
  why: string | null;
  downloadBytes: number | null;
  freeBytes: number | null;
  memoryNeededGb: number;
  step: string | null;
  stepNumber: number;
  steps: number;
  says: string | null;
  licences: string[];
};
