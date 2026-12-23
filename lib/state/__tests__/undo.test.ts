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

import { beginHistoryGesture, endHistoryGesture, stepHistory, useDiagramStore } from '../store';

const store = () => useDiagramStore.getState();
const steps = () => useDiagramStore.temporal.getState().pastStates.length;
const pause = () => vi.advanceTimersByTime(1_000);

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  useDiagramStore.setState({ dslText: '', generatedProjects: [], activeProjectId: null, activeLayer: 'overview', multiLayer: null, overrides: { nodes: {}, groups: {}, edges: {} } });
  pause();
  useDiagramStore.temporal.getState().clear();
});
afterEach(() => vi.useRealTimers());

it('undoes typing one pause at a time, not one letter at a time', () => {
  for (const text of ['A', 'AB', 'ABC']) store().setDsl(text);
  pause();
  store().setDsl('ABC\nD');
  expect(steps()).toBe(2);
  stepHistory('undo');
  expect(store().dslText).toBe('ABC');
  stepHistory('undo');
  expect(store().dslText).toBe('');
  stepHistory('redo');
  expect(store().dslText).toBe('ABC');
});

it('takes no step for selecting, panning or a finished layout', () => {
  store().setSelection({ id: 'a', kind: 'node' });
  store().setViewport({ x: 1, y: 2, scale: 3 });
  store().setTheme('light');
  expect(steps()).toBe(0);
});

it('undoes a moved node', () => {
  store().setOverride('nodes', 'a', { x: 10 });
  store().setOverride('nodes', 'a', { x: 20 });
  stepHistory('undo');
  expect(store().overrides.nodes.a).toEqual({ x: 10 });
});

it('undoes a whole drag in one step', () => {
  store().setOverride('nodes', 'a', { x: 1 });
  beginHistoryGesture();
  for (let x = 2; x < 50; x += 1) store().setOverride('nodes', 'a', { x });
  endHistoryGesture();
  stepHistory('undo');
  expect(store().overrides.nodes.a).toEqual({ x: 1 });
});

it('never brings one project back into another', () => {
  const first = { id: 'one', name: 'One', dsl: 'First', createdAt: 1 };
  const second = { id: 'two', name: 'Two', dsl: 'Second', createdAt: 2 };
  useDiagramStore.setState({ generatedProjects: [first, second] as never });
  store().openProject(first);
  pause();
  store().setDsl('First edited');
  pause();
  store().openProject(second);
  pause();
  stepHistory('undo');
  expect(store().dslText).toBe('Second');
  store().setDsl('Second edited');
  stepHistory('undo');
  expect(store().dslText).toBe('Second');
  expect(store().generatedProjects.map((p) => p.dsl)).toEqual(['First edited', 'Second']);
});

it('starts afresh when another layer is opened, name first and text after', () => {
  store().setDsl('Overview text');
  pause();
  store().setActiveLayer('API');
  store().setDsl('API text');
  pause();
  stepHistory('undo');
  expect(store().dslText).toBe('API text');
});
