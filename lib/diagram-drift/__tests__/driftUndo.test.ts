import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('../../cache/draftCache', () => ({
  deleteDraft: vi.fn(async () => undefined),
  loadDraft: vi.fn(async () => null),
  saveDraft: vi.fn(async () => undefined),
  writeDraftShadow: vi.fn(),
  saveProjectCatalog: vi.fn(async () => undefined),
  loadProjectCatalog: vi.fn(async () => null),
  saveGenerationRun: vi.fn(async () => undefined),
}));

import { applyDriftUpdates } from '@/lib/diagram-drift/applyDrift';
import { stepHistory, useDiagramStore } from '@/lib/state/store';

const store = () => useDiagramStore.getState();
const pause = () => vi.advanceTimersByTime(1_000);

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  useDiagramStore.setState({ dslText: '', generatedProjects: [], activeProjectId: null, activeLayer: 'overview', multiLayer: null, overrides: { nodes: {}, groups: {}, edges: {} } });
  pause();
  useDiagramStore.temporal.getState().clear();
});
afterEach(() => vi.useRealTimers());

it('a drift update is one step of the editor undo, and undo restores the diagram it replaced', () => {
  const before = 'Session [color: blue, source: "src/session.ts:2"]\nAuth -> Session: calls';
  store().setDsl(before);
  pause();
  const after = applyDriftUpdates(before, [{ nodeName: 'Session', kind: 'set-source', source: 'src/auth/session.ts:2' }]);
  store().setDsl(after);
  pause();
  expect(store().dslText).toBe(after);
  stepHistory('undo');
  expect(store().dslText).toBe(before);
});
